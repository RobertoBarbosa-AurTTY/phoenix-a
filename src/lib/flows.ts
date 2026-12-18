import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { migrateProject } from "./migrate.js";

/**
 * Flows: Markdown files with steps the user defines once and every agent follows.
 * `when: always` files are rules appended to the system prompt; the other triggers run
 * their steps after an event (a ticket finished, …). A step starting with `$` is a shell
 * command Phoenix A runs itself and stops on failure; any other step is an instruction
 * sent to Claude.
 */
export type FlowTrigger = "always" | "ticket-opened" | "ticket-done" | "ticket-cancelled" | "manual";
export const TRIGGERS: FlowTrigger[] = ["always", "ticket-opened", "ticket-done", "ticket-cancelled", "manual"];

export const TRIGGER_LABEL: Record<FlowTrigger, string> = {
  always: "always (rule for every agent)",
  "ticket-opened": "when a ticket is opened",
  "ticket-done": "when a ticket is done",
  "ticket-cancelled": "when a ticket is cancelled",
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
  /** `machines:` in the frontmatter: computers (sync names) where it may run; empty = all. */
  machines: string[];
}

/** Whether the flow may run on the computer named `machine` (see lib/sync.ts machineName). */
export const flowRunsOn = (f: Flow, machine: string) => !f.machines.length || f.machines.includes(machine);

export const globalFlowsDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "phoenix-a", "flows");
export const projectFlowsDir = (cwd: string) => join(cwd, ".phoenix-a", "flows");

export const SEED = `---
name: Delivery
description: tests, commit and push when a demand is done
# Change to ticket-done to run it whenever a ticket is done
# (Phoenix A asks first). Others: always, ticket-opened, ticket-cancelled, manual.
when: manual
# Computers where it may run (names from /sync), comma-separated; empty = all.
machines:
---
- $ git status --short
- Run the project's tests (find the command in package.json, Makefile etc.). If any fails, stop and show the error.
- Commit the changes of this demand with a Conventional Commits message that mentions the ticket.
- $ git push
`;

/** Creates the folder with an example flow the first time. */
export function seedFlows(): void {
  if (existsSync(globalFlowsDir)) return;
  try {
    mkdirSync(globalFlowsDir, { recursive: true });
    writeFileSync(join(globalFlowsDir, "delivery.md"), SEED);
  } catch {
    // Flows are optional.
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
  const trigger = (TRIGGERS as string[]).includes(meta.when ?? "") ? (meta.when as FlowTrigger) : "manual";
  return {
    id,
    name: meta.name || id,
    description: meta.description || "",
    trigger,
    steps: parseSteps(body),
    body: body.trim(),
    path,
    project,
    machines: (meta.machines ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean),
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
  migrateProject(cwd);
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
      `---\nname: ${name}\ndescription: what this flow does, in one line\n# always | ticket-opened | ticket-done | ticket-cancelled | manual\nwhen: manual\n# computers where it may run (names from /sync), comma-separated; empty = all\nmachines:\n---\n- $ command Phoenix A runs (stops at the first error)\n- Text instruction Claude carries out\n`,
    );
  }
  return path;
}

/** The part of the system prompt flows add: always-rules, and what runs on its own. */
export function flowsPrompt(all: Flow[], machine: string): string {
  const flows = all.filter((f) => flowRunsOn(f, machine));
  const parts: string[] = [];
  const rules = flows.filter((f) => f.trigger === "always" && f.body);
  if (rules.length) {
    parts.push(
      "User rules that apply to every task, whatever the agent:\n" + rules.map((f) => `## ${f.name}\n${f.body}`).join("\n\n"),
    );
  }
  const auto = flows.filter((f) => f.trigger.startsWith("ticket-") && f.steps.length);
  if (auto.length) {
    parts.push(
      "Phoenix A runs these flows by itself after the event, once the user confirms: " +
        auto.map((f) => `"${f.name}" (${TRIGGER_LABEL[f.trigger]}: ${f.steps.map((s) => (s.shell ? `$ ${s.text}` : s.text)).join(" → ")})`).join("; ") +
        ". Do not run those steps yourself when you change a ticket's status; when a flow sends you one of its steps, do only that step.",
    );
  }
  return parts.join("\n\n");
}
