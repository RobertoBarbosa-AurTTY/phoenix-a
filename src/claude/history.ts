import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { peelReply } from "../lib/reply.js";
import type { Block, Conversation, DiffInfo, ToolBlock } from "../state/types.js";
import { flattenContent } from "./session.js";

/** Claude Code keeps one JSONL file per session under this folder. */
export function projectDir(cwd: string): string {
  return join(homedir(), ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
}

const cache = new Map<string, { mtime: number; info: Conversation | null }>();

export async function listConversations(cwd: string): Promise<Conversation[]> {
  const dir = projectDir(cwd);
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return [];
  }
  const out: Conversation[] = [];
  for (const name of names) {
    const file = join(dir, name);
    try {
      const st = await stat(file);
      const hit = cache.get(file);
      let info = hit && hit.mtime === st.mtimeMs ? hit.info : await summarize(file, st.mtimeMs);
      cache.set(file, { mtime: st.mtimeMs, info });
      if (info) out.push(info);
    } catch {
      // A session file may disappear while we read the folder.
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

async function summarize(file: string, mtime: number): Promise<Conversation | null> {
  const text = await readFile(file, "utf8");
  let title = "";
  let firstPrompt = "";
  let messages = 0;
  for (const line of text.split("\n")) {
    if (line.includes('"aiTitle"') || line.includes('"customTitle"')) {
      const e = parse(line);
      title = e?.customTitle ?? e?.aiTitle ?? title;
      continue;
    }
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    const e = parse(line);
    if (!e || e.isSidechain) continue;
    if (e.type === "user" && humanText(e)) {
      messages++;
      firstPrompt ||= peelReply(humanText(e)!).text;
    } else if (e.type === "assistant" && e.message?.content?.some?.((c: any) => c.type === "text")) {
      messages++;
    }
  }
  if (!firstPrompt) return null;
  const id = file.slice(file.lastIndexOf("/") + 1, -".jsonl".length);
  // Notes the UI prepends ("[O usuário …]") are not what the conversation is about.
  const asked = firstPrompt.startsWith("[") && firstPrompt.includes("]\n\n") ? firstPrompt.slice(firstPrompt.lastIndexOf("]\n\n") + 3) : firstPrompt;
  const promptTitle = asked.replace(/^\[imagem\]\s*$/gm, "").trim().split("\n")[0] || "🖼 imagem";
  return { id, file, title: title || promptTitle.slice(0, 80), mtime, messages };
}

/** Rebuilds the visible blocks of a stored session. */
export async function loadConversation(file: string): Promise<Block[]> {
  const text = await readFile(file, "utf8");
  const blocks: Block[] = [];
  const tools = new Map<string, ToolBlock>();
  let n = 0;
  for (const line of text.split("\n")) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    const e = parse(line);
    if (!e || e.isSidechain || e.isMeta) continue;
    const content = e.message?.content;
    if (e.type === "user") {
      const human = humanText(e);
      if (human) {
        const peeled = peelReply(human);
        blocks.push({ kind: "user", id: `h${n++}`, text: peeled.text, at: Date.parse(e.timestamp) || undefined, reply: peeled.reply });
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const c of content) {
        if (c.type !== "tool_result") continue;
        const tool = tools.get(c.tool_use_id);
        if (!tool) continue;
        const updated: ToolBlock = {
          ...tool,
          status: c.is_error ? "error" : "ok",
          result: flattenContent(c.content),
        };
        tools.set(tool.id, updated);
        blocks[blocks.indexOf(tool)] = updated;
      }
    } else if (Array.isArray(content)) {
      for (const c of content) {
        if (c.type === "text" && c.text?.trim()) {
          blocks.push({ kind: "text", id: `h${n++}`, text: c.text, at: Date.parse(e.timestamp) || undefined });
        } else if (c.type === "tool_use") {
          const tool: ToolBlock = {
            kind: "tool",
            id: c.id,
            name: c.name,
            input: c.input ?? {},
            status: "ok",
            startedAt: 0,
            expanded: false,
          };
          const diff = historyDiff(c.name, tool.input);
          if (diff) tool.diff = diff;
          tools.set(c.id, tool);
          blocks.push(tool);
        }
      }
    }
  }
  return blocks;
}

/** Stored sessions no longer have the old file, so these diffs carry no line numbers. */
function historyDiff(name: string, input: Record<string, unknown>): DiffInfo | undefined {
  const file = typeof input.file_path === "string" ? input.file_path : "";
  const lines = (v: unknown) => (typeof v === "string" ? v.replace(/\n$/, "").split("\n") : []);
  if (name === "Edit") return clip({ file, startLine: 0, removed: lines(input.old_string), added: lines(input.new_string), hidden: 0 });
  if (name === "Write") return clip({ file, startLine: 0, removed: [], added: lines(input.content), hidden: 0 });
  return undefined;
}

function clip(d: DiffInfo): DiffInfo {
  const max = 30;
  const removed = d.removed.slice(0, max / 2);
  const added = d.added.slice(0, max - removed.length);
  return { ...d, removed, added, hidden: d.removed.length + d.added.length - removed.length - added.length };
}

export function humanText(e: any): string | undefined {
  if (e.isMeta) return undefined;
  const content = e.message?.content;
  let text: string | undefined;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content) && content.every((c: any) => c.type === "text" || c.type === "image")) {
    text = content.map((c: any) => (c.type === "text" ? c.text : "[imagem]")).join("\n");
  }
  if (!text || text.trimStart().startsWith("<")) return undefined;
  return text;
}

export function parse(line: string): any {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
