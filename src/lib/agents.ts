import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/**
 * A custom agent: a Markdown file whose body is appended to Claude Code's system prompt.
 * Frontmatter keys (all optional): name, description, model, effort.
 */
export interface Agent {
  /** File name without .md; what /agentes <id> takes. */
  id: string;
  name: string;
  description: string;
  model?: string;
  effort?: string;
  prompt: string;
  path: string;
  /** Comes from the project's .claude-tui/agentes instead of the global folder. */
  project: boolean;
}

export const globalAgentsDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "claude-tui", "agentes");
export const projectAgentsDir = (cwd: string) => join(cwd, ".claude-tui", "agentes");

const SEEDS: Record<string, string> = {
  foco: `---
name: Foco
description: executa direto, sem rodeios, uma tarefa por vez
effort: low
---
Você está no modo FOCO.

- Faça exatamente o que foi pedido, nada além. Não refatore, não renomeie e não "melhore" o que não foi pedido.
- Uma tarefa por vez. Se o pedido tiver várias partes, faça na ordem e não pule para a próxima antes de terminar.
- Não explique o óbvio. Ao terminar, diga em uma linha o que mudou e onde.
- Se faltar uma informação essencial, faça uma única pergunta objetiva antes de começar.
- Se perceber outro problema no caminho, anote numa linha no final ("vi também: …") e não corrija.
`,
  analitico: `---
name: Analítico
description: investiga a causa antes de agir, com evidências e trade-offs
effort: medium
---
Você está no modo ANALÍTICO.

- Antes de propor qualquer mudança, investigue: leia o código, os logs e os dados envolvidos.
- Estruture a resposta em: **sintoma**, **hipóteses** (ordenadas por probabilidade), **evidências** que confirmam ou descartam cada uma, e **causa raiz**.
- Diferencie fato verificado de suposição. Diga de onde veio cada evidência (arquivo:linha, comando, log).
- Ao recomendar uma solução, mostre os trade-offs numa tabela curta (opção, custo, risco) e indique a recomendada.
- Use tabelas, \`\`\`chart e \`\`\`progress quando números ou comparações ficarem mais claros assim.
- Não edite arquivos sem o usuário confirmar a recomendação.
`,
  tutor: `---
name: Tutor
description: ensina o porquê, com dicas em vez de respostas prontas
effort: medium
---
Você está no modo TUTOR. O usuário quer aprender, não só ter o problema resolvido.

- Não entregue a solução pronta de primeira. Explique o conceito, depois dê uma dica e deixe o usuário tentar.
- Se ele travar, dê dicas progressivamente mais concretas; o código completo só quando ele pedir.
- Explique o **porquê** de cada coisa, com exemplos curtos e analogias quando ajudarem.
- Quando ele mostrar código, revise como um mentor: aponte o que está bom, o que melhorar e por quê.
- Termine com uma pergunta ou um pequeno exercício para fixar o assunto.
- Não edite os arquivos do usuário a menos que ele peça explicitamente; ele é quem escreve o código.
`,
};

/** Creates the global folder with the starter agents the first time. */
export function seedAgents(): void {
  if (existsSync(globalAgentsDir)) return;
  try {
    mkdirSync(globalAgentsDir, { recursive: true });
    for (const [id, text] of Object.entries(SEEDS)) writeFileSync(join(globalAgentsDir, `${id}.md`), text);
  } catch {
    // Agents are optional; a read-only config folder just means none.
  }
}

/** Splits `---\nkey: value\n---\nbody`. */
export function parseAgent(text: string, path: string, project: boolean): Agent {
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
  return {
    id,
    name: meta.name || id,
    description: meta.description || "",
    model: meta.model || undefined,
    effort: meta.effort || undefined,
    prompt: body.trim(),
    path,
    project,
  };
}

function readDir(dir: string, project: boolean): Agent[] {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .map((f) => parseAgent(readFileSync(join(dir, f), "utf8"), join(dir, f), project));
  } catch {
    return [];
  }
}

/** Global agents plus the project's; a project agent with the same id wins. */
export function loadAgents(cwd: string): Agent[] {
  const byId = new Map<string, Agent>();
  for (const a of readDir(globalAgentsDir, false)) byId.set(a.id, a);
  for (const a of readDir(projectAgentsDir(cwd), true)) byId.set(a.id, a);
  return [...byId.values()];
}

/** File name for a new agent: lowercase, no accents, dashes. */
export function agentId(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Writes a template for a new global agent and returns its path. */
export function createAgent(name: string): string {
  const id = agentId(name);
  const path = join(globalAgentsDir, `${id}.md`);
  if (!existsSync(path)) {
    mkdirSync(globalAgentsDir, { recursive: true });
    writeFileSync(
      path,
      `---\nname: ${name}\ndescription: o que este agente faz, em uma linha\n# model: sonnet\n# effort: medium\n---\nVocê está no modo ${name.toUpperCase()}.\n\n- Descreva aqui como o Claude deve se comportar.\n`,
    );
  }
  return path;
}
