/**
 * Titles for conversations started here. Claude Code only names sessions in
 * its interactive mode; `claude -p` sessions have none, so the sidebar would
 * show their first line. After a turn ends, Haiku reads the start of the
 * conversation and writes a short title into the session file, in the same
 * `ai-title` entry Claude Code uses (so `/resume` shows it too).
 *
 * A title is made after the first answer and made again once the
 * conversation has grown (REFRESH_AT messages), when its subject is clearer.
 * Titles you set in Claude Code (`customTitle`), or that it made itself, are
 * never replaced.
 */
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { humanText, parse, projectDir } from "./history.js";

/** Messages (yours + answers) after which a title made early is redone once. */
const REFRESH_AT = 6;
/** Characters of conversation sent to make the title. */
const EXCERPT = 4000;

const SYSTEM = [
  "Você dá títulos curtos a conversas entre um usuário e um assistente de programação.",
  "Responda só com o título: 3 a 7 palavras, no idioma da conversa, sem aspas, sem ponto final, sem emoji.",
  "Diga o assunto ou a tarefa (ex.: Corrigir login com JWT), não o tipo de conversa.",
].join(" ");

interface SessionInfo {
  /** Conversation text to title, oldest first, already cut to EXCERPT. */
  excerpt: string;
  messages: number;
  /** A title set by the user or by Claude Code itself: leave it alone. */
  foreignTitle: boolean;
  /** Message count when Phoenix A last titled it; undefined if never. */
  titledAt?: number;
}

/** UI notes ("[O usuário desfez…]") prepended to a message are not what it is about. */
const withoutNotes = (text: string) =>
  text.startsWith("[") && text.includes("]\n\n") ? text.slice(text.lastIndexOf("]\n\n") + 3) : text;

function readSession(file: string): SessionInfo | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const parts: string[] = [];
  let size = 0;
  let messages = 0;
  let foreignTitle = false;
  let titledAt: number | undefined;
  for (const line of text.split("\n")) {
    if (line.includes('"customTitle"') || line.includes('"aiTitle"')) {
      const e = parse(line);
      if (e?.customTitle || (e?.aiTitle && e.phxMessages === undefined)) foreignTitle = true;
      else if (e?.aiTitle) titledAt = e.phxMessages;
      continue;
    }
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    const e = parse(line);
    if (!e || e.isSidechain) continue;
    let part: string | undefined;
    if (e.type === "user") {
      const human = humanText(e);
      if (human) part = `USUÁRIO: ${withoutNotes(human).replace(/\[imagem\]/g, "(imagem)").trim()}`;
    } else if (Array.isArray(e.message?.content)) {
      const said = e.message.content.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n").trim();
      if (said) part = `ASSISTENTE: ${said}`;
    }
    if (!part) continue;
    messages++;
    if (size < EXCERPT) {
      parts.push(part.slice(0, EXCERPT - size));
      size += part.length;
    }
  }
  return { excerpt: parts.join("\n\n"), messages, foreignTitle, titledAt };
}

/** Asks Haiku for a title; undefined on any failure (titles are a convenience). */
function askTitle(excerpt: string): Promise<string | undefined> {
  return new Promise((done) => {
    const args = ["-p", "--model", "haiku", "--no-session-persistence", "--tools", "", "--strict-mcp-config", "--system-prompt", SYSTEM];
    // Outside the project, so its CLAUDE.md does not ride along with a 1-line request.
    const p = spawn("claude", args, { cwd: tmpdir(), stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => p.kill("SIGTERM"), 60_000);
    p.stdout.on("data", (c: Buffer) => (out += c.toString()));
    p.on("error", () => done(undefined));
    p.on("close", (code) => {
      clearTimeout(timer);
      const title = out
        .trim()
        .split("\n")[0]!
        .replace(/^(título|title)\s*:\s*/i, "")
        .replace(/^["'“”«»*#\s]+|["'“”«»*.\s]+$/g, "")
        .slice(0, 80);
      done(code === 0 && title ? title : undefined);
    });
    p.stdin.on("error", () => {});
    p.stdin.end(`Conversa:\n${excerpt}\n\nTítulo:`);
  });
}

const working = new Set<string>();

/**
 * Titles the session if it needs one (see the header). Resolves true when a
 * title was written, so the caller can refresh the conversation list.
 */
export async function titleSession(cwd: string, sessionId: string): Promise<boolean> {
  const file = join(projectDir(cwd), `${sessionId}.jsonl`);
  if (working.has(file)) return false;
  const info = readSession(file);
  if (!info || info.foreignTitle || !info.excerpt) return false;
  const due = info.titledAt === undefined || (info.titledAt < REFRESH_AT && info.messages >= REFRESH_AT);
  if (!due) return false;
  working.add(file);
  try {
    const title = await askTitle(info.excerpt);
    if (!title) return false;
    // One short appended line: safe even if the claude process appends at the same time.
    appendFileSync(file, JSON.stringify({ type: "ai-title", aiTitle: title, sessionId, phxMessages: info.messages }) + "\n");
    return true;
  } finally {
    working.delete(file);
  }
}
