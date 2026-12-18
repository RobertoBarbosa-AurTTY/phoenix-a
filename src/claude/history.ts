import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Claude Code keeps one JSONL file per session under this folder. */
export function projectDir(cwd: string): string {
  return join(homedir(), ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
}

export interface TranscriptMessage {
  role: "user" | "assistant";
  text: string;
}

type Part = { type?: string; text?: string };

/** Plain text of a message content: the string itself, or its text parts (tool calls, results and thinking are left out). */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as Part[]).filter((p) => p.type === "text" && p.text).map((p) => p.text).join("\n");
}

/** Text that Claude Code adds to the user's turn (slash commands, reminders, interruptions), not typed by the user. */
const injected = (text: string) => /^\s*<(command-|local-command|system-reminder|bash-|task-notification)/.test(text) || text.startsWith("[Request interrupted");

/**
 * The messages of a saved session, oldest first: what the user typed and the text of each answer.
 * Consecutive assistant lines (one per content block) are joined. [] when the file is gone.
 */
export function readTranscript(cwd: string, sessionId: string, dir = projectDir(cwd)): TranscriptMessage[] {
  const file = join(dir, `${sessionId}.jsonl`);
  if (!existsSync(file)) return [];
  const out: TranscriptMessage[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    let entry: { type?: string; isMeta?: boolean; isSidechain?: boolean; message?: { content?: unknown } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if ((entry.type !== "user" && entry.type !== "assistant") || entry.isMeta || entry.isSidechain) continue;
    const text = contentText(entry.message?.content).trim();
    if (!text || (entry.type === "user" && injected(text))) continue;
    const last = out[out.length - 1];
    if (entry.type === "assistant" && last?.role === "assistant") last.text += `\n\n${text}`;
    else out.push({ role: entry.type, text });
  }
  return out;
}
