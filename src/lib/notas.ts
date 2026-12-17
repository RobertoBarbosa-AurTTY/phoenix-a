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
export interface Nota {
  path: string;
  /** File name without .md. */
  title: string;
  /** Modification time in ms. */
  mtime: number;
}

/** PHX_NOTAS_DIR (accepts ~), else Obsidian Vault/Melancolias in the home folder. */
export function notasDir(): string {
  const env = process.env.PHX_NOTAS_DIR;
  return env ? expandHome(env) : join(homedir(), "Obsidian Vault", "Melancolias");
}

/** Notes in `dir`, newest first; missing folder means none. */
export function listNotas(dir = notasDir()): Nota[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
  const notas: Nota[] = [];
  for (const f of names) {
    const path = join(dir, f);
    try {
      notas.push({ path, title: basename(f, ".md"), mtime: statSync(path).mtimeMs });
    } catch {
      // A file that vanished between readdir and stat is skipped.
    }
  }
  return notas.sort((a, b) => b.mtime - a.mtime);
}

/** Characters that cannot appear in a file name (or break links). */
const cleanTitle = (s: string) => s.replace(/[\\/:*?"<>|]/g, "").replace(/\s+/g, " ").trim().slice(0, 80).trim();

/** Creates `<title>.md` (with " 2", " 3"… when taken) and returns its path. */
export function createNota(title: string, dir = notasDir()): string {
  const name = cleanTitle(title);
  if (!name) throw new Error("dê um título à nota");
  mkdirSync(dir, { recursive: true });
  let path = join(dir, `${name}.md`);
  for (let n = 2; existsSync(path); n++) path = join(dir, `${name} ${n}.md`);
  writeFileSync(path, `# ${name}\n\n`);
  return path;
}

const PROMPT =
  "Você é um revisor de texto em português do Brasil. " +
  "Corrija ortografia, acentuação, concordância, pontuação e erros de digitação. " +
  "Preserve a voz, o estilo, o vocabulário e a ordem das ideias do autor: não reescreva, não resuma nem acrescente nada. " +
  "Mantenha a formatação Markdown existente (inclusive um título `# ...` na primeira linha) e separe parágrafos por linha em branco. " +
  "Responda SOMENTE com o texto corrigido, sem comentários nem cercas de código.";

const TIMEOUT_MS = 120_000;

/**
 * Runs the proofreading prompt through `claude -p`. `--safe-mode` skips
 * CLAUDE.md, hooks and customizations while keeping the normal login
 * (`--bare` would require an API key); no tools are offered.
 */
export function runClaude(texto: string): Promise<string> {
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
      fail(new Error("o Claude demorou demais para responder"));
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
    proc.on("error", (e) => finish(new Error(`não consegui rodar o claude: ${e.message}`)));
    proc.on("close", (code) => {
      if (code !== 0) {
        const msg = err.trim().split("\n").find((l) => l.trim()) ?? "";
        return finish(new Error(msg ? `o Claude falhou: ${msg.trim().slice(0, 200)}` : `o Claude falhou (código ${code})`));
      }
      const text = out.trim();
      if (!text) return finish(new Error("o Claude não devolveu texto"));
      finish(undefined, text);
    });
    proc.stdin.on("error", () => {});
    proc.stdin.end(texto);
  });
}

/** Corrects the text with Claude (or `run`, for tests); empty output rejects. */
export async function corrigirTexto(texto: string, run: (texto: string) => Promise<string> = runClaude): Promise<string> {
  const out = (await run(texto)).trim();
  if (!out) throw new Error("o Claude não devolveu texto");
  return out;
}
