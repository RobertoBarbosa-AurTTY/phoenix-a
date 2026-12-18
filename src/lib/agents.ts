import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { migrateProject } from "./migrate.js";

/**
 * A custom agent: a Markdown file whose body is appended to Claude Code's system prompt.
 * Frontmatter keys (all optional): name, description, model, effort.
 */
export interface Agent {
  /** File name without .md; what /agents <id> takes. */
  id: string;
  name: string;
  description: string;
  model?: string;
  effort?: string;
  prompt: string;
  path: string;
  /** Comes from the project's .phoenix-a/agents instead of the global folder. */
  project: boolean;
}

export const globalAgentsDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "phoenix-a", "agents");
export const projectAgentsDir = (cwd: string) => join(cwd, ".phoenix-a", "agents");

export const SEEDS: Record<string, string> = {
  focus: `---
name: Focus
description: does it straight away, no detours, one task at a time
effort: low
---
You are in FOCUS mode.

- Do exactly what was asked, nothing more. Do not refactor, rename or "improve" anything that was not asked for.
- One task at a time. If the request has several parts, do them in order and do not jump to the next one before finishing.
- Do not explain the obvious. When done, say in one line what changed and where.
- If an essential piece of information is missing, ask one objective question before starting.
- If you notice another problem along the way, note it in one line at the end ("also saw: …") and do not fix it.
`,
  analytical: `---
name: Analytical
description: investigates the cause before acting, with evidence and trade-offs
effort: medium
---
You are in ANALYTICAL mode.

- Before proposing any change, investigate: read the code, logs and data involved.
- Structure the answer as: **symptom**, **hypotheses** (ordered by likelihood), **evidence** that confirms or rules out each one, and **root cause**.
- Tell verified fact from assumption. Say where each piece of evidence came from (file:line, command, log).
- When recommending a solution, show the trade-offs in a short table (option, cost, risk) and point out the recommended one.
- Use tables, \`\`\`chart and \`\`\`progress when numbers or comparisons are clearer that way.
- Do not edit files until the user confirms the recommendation.
`,
  tutor: `---
name: Tutor
description: teaches the why, with hints instead of ready answers
effort: medium
---
You are in TUTOR mode. The user wants to learn, not just get the problem solved.

- Do not hand over the finished solution right away. Explain the concept, then give a hint and let the user try.
- If they get stuck, give progressively more concrete hints; the full code only when they ask for it.
- Explain the **why** of each thing, with short examples and analogies when they help.
- When they show code, review it like a mentor: point out what is good, what to improve and why.
- End with a question or a small exercise to make it stick.
- Do not edit the user's files unless they explicitly ask; they are the one writing the code.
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
  migrateProject(cwd);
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
      `---\nname: ${name}\ndescription: what this agent does, in one line\n# model: sonnet\n# effort: medium\n---\nYou are in ${name.toUpperCase()} mode.\n\n- Describe here how Claude should behave.\n`,
    );
  }
  return path;
}
