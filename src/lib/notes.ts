import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expandHome } from "./system.js";

/**
 * Personal notes: one Markdown file per note in the notes folder, edited in
 * the ctrl+p overlay. A correction pass sends the text to Claude as a pure
 * proofreader and returns the corrected Markdown.
 */
export interface Note {
  path: string;
  /** File name without .md. */
  title: string;
  /** Modification time in ms. */
  mtime: number;
}

/** PHX_NOTES_DIR (accepts ~), else Obsidian Vault/Melancolias in the home folder. */
export function notesDir(): string {
  const env = process.env.PHX_NOTES_DIR;
  return env ? expandHome(env) : join(homedir(), "Obsidian Vault", "Melancolias");
}

/** Notes in `dir`, newest first; missing folder means none. */
export function listNotes(dir = notesDir()): Note[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
  const notes: Note[] = [];
  for (const f of names) {
    const path = join(dir, f);
    try {
      notes.push({ path, title: basename(f, ".md"), mtime: statSync(path).mtimeMs });
    } catch {
      // A file that vanished between readdir and stat is skipped.
    }
  }
  return notes.sort((a, b) => b.mtime - a.mtime);
}

/** Characters that cannot appear in a file name (or break links). */
const cleanTitle = (s: string) => s.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim().slice(0, 80).trim();

/** Creates `<title>.md` (with " 2", " 3"… when taken) and returns its path. */
export function createNote(title: string, dir = notesDir()): string {
  const name = cleanTitle(title);
  if (!name) throw new Error("give the note a title");
  mkdirSync(dir, { recursive: true });
  let path = join(dir, `${name}.md`);
  for (let n = 2; existsSync(path); n++) path = join(dir, `${name} ${n}.md`);
  writeFileSync(path, `# ${name}\n\n`);
  return path;
}

const PROMPT =
  "You are a proofreader. Work in the language the text is written in, and keep it in that language. " +
  "Fix spelling, accents, agreement, punctuation and typos. " +
  "Keep the author's voice, style, vocabulary and order of ideas: do not rewrite, summarize or add anything. " +
  "Keep the existing Markdown formatting (including a `# ...` title on the first line) and separate paragraphs with a blank line. " +
  "Reply ONLY with the corrected text, without comments or code fences.";

const TIMEOUT_MS = 120_000;

/**
 * Runs the proofreading prompt through `claude -p`. `--safe-mode` skips
 * CLAUDE.md, hooks and customizations while keeping the normal login
 * (`--bare` would require an API key); no tools are offered.
 */
export function runClaude(text: string): Promise<string> {
  return new Promise((done, fail) => {
    const proc = spawn(
      "claude",
      ["-p", "--model", "sonnet", "--no-session-persistence", "--safe-mode", "--tools", "", "--system-prompt", PROMPT],
      { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill("SIGKILL");
      fail(new Error("Claude took too long to answer"));
    }, TIMEOUT_MS);
    const finish = (e?: Error, text?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (e) fail(e);
      else done(text!);
    };
    proc.stdout.on("data", (b: Buffer) => {
      out += b.toString();
    });
    proc.stderr.on("data", (b: Buffer) => {
      err += b.toString();
    });
    proc.on("error", (e) => finish(new Error(`could not run claude: ${e.message}`)));
    proc.on("close", (code) => {
      if (code !== 0) {
        const msg = err.trim().split("\n").find((l) => l.trim()) ?? "";
        return finish(new Error(msg ? `Claude failed: ${msg.trim().slice(0, 200)}` : `Claude failed (exit code ${code})`));
      }
      const text = out.trim();
      if (!text) return finish(new Error("Claude returned no text"));
      finish(undefined, text);
    });
    proc.stdin.on("error", () => {});
    proc.stdin.end(text);
  });
}

/** Corrects the text with Claude (or `run`, for tests); empty output rejects. */
export async function fixText(text: string, run: (text: string) => Promise<string> = runClaude): Promise<string> {
  const out = (await run(text)).trim();
  if (!out) throw new Error("Claude returned no text");
  return out;
}
