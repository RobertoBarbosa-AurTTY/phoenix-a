import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/**
 * Orchestration: Markdown files with steps the user defines once and every agent follows.
 * `quando: sempre` files are rules appended to the system prompt; the other triggers run
 * their steps after an event (a ticket finished, …). A step starting with `$` is a shell
 * command Phoenix A runs itself and stops on failure; any other step is an instruction
 * sent to Claude.
 */
export type FlowTrigger = "sempre" | "ticket-aberto" | "ticket-finalizado" | "ticket-cancelado" | "manual";
export const TRIGGERS: FlowTrigger[] = ["sempre", "ticket-aberto", "ticket-finalizado", "ticket-cancelado", "manual"];

export const TRIGGER_LABEL: Record<FlowTrigger, string> = {
  sempre: "sempre (regra para todo agente)",
  "ticket-aberto": "ao abrir ticket",
  "ticket-finalizado": "ao finalizar ticket",
  "ticket-cancelado": "ao cancelar ticket",
  manual: "manual",
};

export interface FlowStepDef {
  text: string;
  /** A `$ command` Phoenix A runs; otherwise an instruction for Claude. */
  shell: boolean;
}

export interface Flow {
  id: string;
  name: string;
  description: string;
  trigger: FlowTrigger;
  steps: FlowStepDef[];
  /** The text after the frontmatter, as written. */
  body: string;
  path: string;
  project: boolean;
  /** `maquinas:` in the frontmatter: computers (sync names) where it may run; empty = all. */
  machines: string[];
}

/** Whether the flow may run on the computer named `machine` (see lib/sync.ts machineName). */
export const flowRunsOn = (f: Flow, machine: string) => !f.machines.length || f.machines.includes(machine);

export const globalFlowsDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "phoenix-a", "orquestracao");
export const projectFlowsDir = (cwd: string) => join(cwd, ".phoenix-a", "orquestracao");

const SEED = `---
name: Entrega
description: testes, commit e push ao finalizar uma demanda
# Troque para ticket-finalizado para rodar sempre que um ticket for finalizado
# (o Phoenix A pergunta antes). Outros: sempre, ticket-aberto, ticket-cancelado, manual.
quando: manual
# Computadores onde pode rodar (nomes do /sync), separados por vírgula; vazio = todos.
maquinas:
---
- $ git status --short
- Rode os testes do projeto (descubra o comando no package.json, Makefile etc.). Se algum falhar, pare e mostre o erro.
- Faça o commit das mudanças desta demanda com uma mensagem no padrão Conventional Commits, em português, citando o ticket.
- $ git push
`;

/** Creates the folder with an example flow the first time. */
export function seedFlows(): void {
  if (existsSync(globalFlowsDir)) return;
  try {
    mkdirSync(globalFlowsDir, { recursive: true });
    writeFileSync(join(globalFlowsDir, "entrega.md"), SEED);
  } catch {
    // Orchestration is optional.
  }
}

/** One step per list item or line; headings, comments and blank lines are skipped. */
export function parseSteps(body: string): FlowStepDef[] {
  const steps: FlowStepDef[] = [];
  let comment = false;
  for (const raw of body.split(/\r?\n/)) {
    let line = raw.trim();
    if (line.startsWith("<!--")) comment = true;
    if (comment) {
      if (line.includes("-->")) comment = false;
      continue;
    }
    if (!line || line.startsWith("#") || line.startsWith(">")) continue;
    line = line.replace(/^(?:[-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX]\]\s+/, "");
    const cmd = line.match(/^`?\$\s+(.+?)`?$/);
    if (cmd) steps.push({ text: cmd[1]!.trim(), shell: true });
    else if (line) steps.push({ text: line, shell: false });
  }
  return steps;
}

export function parseFlow(text: string, path: string, project: boolean): Flow {
  const id = basename(path).replace(/\.md$/, "");
  const meta: Record<string, string> = {};
  let body = text;
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (m) {
    for (const line of m[1]!.split(/\r?\n/)) {
      const kv = line.match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
      if (kv) meta[kv[1]!.toLowerCase()] = kv[2]!.replace(/^["']|["']$/g, "");
    }
    body = m[2]!;
  }
  const trigger = (TRIGGERS as string[]).includes(meta.quando ?? "") ? (meta.quando as FlowTrigger) : "manual";
  return {
    id,
    name: meta.name || id,
    description: meta.description || "",
    trigger,
    steps: parseSteps(body),
    body: body.trim(),
    path,
    project,
    machines: (meta.maquinas ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean),
  };
}

function readDir(dir: string, project: boolean): Flow[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .map((f) => parseFlow(readFileSync(join(dir, f), "utf8"), join(dir, f), project));
  } catch {
    return [];
  }
}

/** Global flows plus the project's; a project flow with the same id wins. */
export function loadFlows(cwd: string): Flow[] {
  const byId = new Map<string, Flow>();
  for (const f of readDir(globalFlowsDir, false)) byId.set(f.id, f);
  for (const f of readDir(projectFlowsDir(cwd), true)) byId.set(f.id, f);
  return [...byId.values()];
}

/** Writes a template for a new global flow and returns its path. */
export function createFlow(id: string, name: string): string {
  const path = join(globalFlowsDir, `${id}.md`);
  if (!existsSync(path)) {
    mkdirSync(globalFlowsDir, { recursive: true });
    writeFileSync(
      path,
      `---\nname: ${name}\ndescription: o que esta orquestração faz, em uma linha\n# sempre | ticket-aberto | ticket-finalizado | ticket-cancelado | manual\nquando: manual\n# computadores onde pode rodar (nomes do /sync), separados por vírgula; vazio = todos\nmaquinas:\n---\n- $ comando que o Phoenix A roda (para no primeiro erro)\n- Instrução em texto que o Claude executa\n`,
    );
  }
  return path;
}

/** The part of the system prompt orchestration adds: always-rules, and what runs on its own. */
export function flowsPrompt(all: Flow[], machine: string): string {
  const flows = all.filter((f) => flowRunsOn(f, machine));
  const parts: string[] = [];
  const rules = flows.filter((f) => f.trigger === "sempre" && f.body);
  if (rules.length) {
    parts.push(
      "User rules that apply to every task, whatever the agent:\n" + rules.map((f) => `## ${f.name}\n${f.body}`).join("\n\n"),
    );
  }
  const auto = flows.filter((f) => f.trigger.startsWith("ticket-") && f.steps.length);
  if (auto.length) {
    parts.push(
      "Phoenix A runs these orchestration flows by itself after the event, once the user confirms: " +
        auto.map((f) => `"${f.name}" (${TRIGGER_LABEL[f.trigger]}: ${f.steps.map((s) => (s.shell ? `$ ${s.text}` : s.text)).join(" → ")})`).join("; ") +
        ". Do not run those steps yourself when you change a ticket's status; when a flow sends you one of its steps, do only that step.",
    );
  }
  return parts.join("\n\n");
}
