import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";

export function gitBranch(cwd: string): Promise<string | undefined> {
  return new Promise((done) => {
    execFile("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, timeout: 2000 }, (err, out) =>
      done(err ? undefined : out.trim() || undefined),
    );
  });
}

/** Runs a `!` shell command in the tab's folder, capturing combined output. */
export function runShell(command: string, cwd: string, timeoutMs = 60_000): Promise<{ output: string; exitCode: number }> {
  return new Promise((done) => {
    const proc = spawn(process.env.SHELL || "sh", ["-c", command], { cwd, env: process.env });
    let output = "";
    const add = (b: Buffer) => {
      output = (output + b.toString()).slice(-200_000);
    };
    proc.stdout.on("data", add);
    proc.stderr.on("data", add);
    const timer = setTimeout(() => {
      output += `\n[tempo esgotado após ${Math.round(timeoutMs / 1000)}s]`;
      proc.kill("SIGKILL");
    }, timeoutMs);
    proc.on("error", (e) => {
      clearTimeout(timer);
      done({ output: e.message, exitCode: 127 });
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      done({ output: output || "(sem saída)", exitCode: code ?? 1 });
    });
    proc.stdin.end();
  });
}

const fileCache = new Map<string, Promise<string[]>>();

/** Files offered by `@` completion: git-tracked files, or a shallow walk outside git. */
export function projectFiles(cwd: string): Promise<string[]> {
  let hit = fileCache.get(cwd);
  if (!hit) {
    hit = new Promise((done) => {
      execFile(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard"],
        { cwd, timeout: 3000, maxBuffer: 32 * 1024 * 1024 },
        (err, out) => {
          if (!err) return done(out.split("\n").filter(Boolean).slice(0, 20_000));
          walk(cwd, cwd, 0, []).then(done, () => done([]));
        },
      );
    });
    fileCache.set(cwd, hit);
    setTimeout(() => fileCache.delete(cwd), 30_000);
  }
  return hit;
}

const SKIP = new Set(["node_modules", ".git", "dist", "build", ".cache", "target", ".venv", "__pycache__"]);

async function walk(root: string, dir: string, depth: number, acc: string[]): Promise<string[]> {
  if (depth > 4 || acc.length > 5000) return acc;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") && depth === 0 && e.name !== ".claude") continue;
    if (SKIP.has(e.name)) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) await walk(root, full, depth + 1, acc);
    else acc.push(relative(root, full));
  }
  return acc;
}

export interface Config {
  theme?: string;
  sidebar?: boolean;
  sidebarMini?: boolean;
  redact?: boolean;
  tabs?: string[];
  /** Each open tab's model, by directory. */
  tabModels?: Record<string, string>;
  /** Model for tabs with no choice of their own (new directories). */
  model?: string;
  effort?: string;
  details?: boolean;
  commands?: string[];
  limits?: import("../claude/session.js").PlanLimits;
  /** Custom agent id (file name in agentes/); unset = default style. */
  agent?: string;
  /** Demand tickets in the Obsidian vault (default on). */
  tickets?: boolean;
  /** Prune old tool outputs from the request on providers without a prompt cache (default on). */
  prune?: boolean;
}

/** What the UI can render; appended for every agent. */
export const UI_PROMPT = [
  "You are talking to the user through a compact terminal chat UI that already shows every tool call.",
  "Reply in the user's language.",
  "The UI renders Markdown well: headings, lists, bordered tables, callouts (> [!NOTE], > [!TIP], > [!WARNING])",
  "and two special fenced blocks. A ```chart block draws a horizontal bar chart from lines 'Label: number'",
  "(optional first line 'title: ...'); a ```progress block draws progress bars from lines 'Label: 45%' or 'Label: 3/10'.",
  "Use these visuals when they make numbers, comparisons or status clearer than prose; otherwise keep plain text.",
].join(" ");

/** The default style: a clean chat, only what matters. */
export const CONCISE_STYLE = [
  "Reply only with what the user needs: the answer, the result, or the one question you need answered.",
  "Do not narrate what you are going to do or what you did step by step, do not list the files you read",
  "or the commands you ran, and do not add recaps, caveats or offers of more help unless they are essential.",
  "Keep answers short: a few sentences or a short list. Use code blocks only for code the user needs.",
  "Give one recommendation, not a menu of alternatives, and stop when the answer is complete:",
  "no closing suggestions such as 'if you prefer…' or 'it is also worth…'.",
].join(" ");

/** Appended to Claude Code's system prompt when no custom agent is chosen. */
export const CONCISE_PROMPT = `${UI_PROMPT}\n\n${CONCISE_STYLE}`;

export const configDir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "phoenix-a");
const configFile = join(configDir, "config.json");

/** Tokens the triagem MCP kept out of Claude today: (log read − summary returned) / 4, an estimate. */
export async function savedToday(): Promise<number> {
  const today = new Date().toDateString();
  const text = await readFile(join(homedir(), ".cache/triagem/uso.jsonl"), "utf8").catch(() => "");
  let chars = 0;
  for (const line of text.split("\n")) {
    if (!line) continue;
    const u = JSON.parse(line) as { em: string; lidos: number; devolvidos: number };
    if (new Date(u.em).toDateString() === today) chars += Math.max(0, u.lidos - u.devolvidos);
  }
  return Math.round(chars / 4);
}

export async function loadConfig(): Promise<Config> {
  try {
    return JSON.parse(await readFile(configFile, "utf8"));
  } catch {
    return {};
  }
}

export async function saveConfig(config: Config): Promise<void> {
  try {
    await mkdir(configDir, { recursive: true });
    await writeFile(configFile, JSON.stringify(config, null, 2));
  } catch {
    // Settings are a convenience; never crash over them.
  }
}

export function expandHome(path: string): string {
  return path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** /home/me/x → ~/x, for paths shown in the UI. */
export function tildePath(path: string): string {
  const home = process.env.HOME ?? "";
  return home && path.startsWith(home + "/") ? "~" + path.slice(home.length) : path;
}

export const hasClaudeMd = (cwd: string) => existsSync(join(cwd, "CLAUDE.md"));

export function relativeTime(ms: number): string {
  const diff = Date.now() - ms;
  const d = new Date(ms);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (diff < 5 * 60_000) return "agora";
  if (diff < 60 * 60_000) return `${Math.round(diff / 60_000)} min`;
  if (d.toDateString() === today.toDateString())
    return `hoje ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === yesterday.toDateString()) return "ontem";
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function shortModel(model: string | undefined): string {
  if (!model) return "padrão";
  if (model === "deepclaude-pro") return "deepclaude pro";
  if (model === "deepclaude-flash") return "deepclaude flash";
  if (model === "orquestrador") return "deepclaude";
  if (model === "orquestrador-opus") return "deepclaude opus";
  return model
    .replace(/^claude-/, "")
    .replace(/\[.*\]$/, "")
    .replace(/-(\d+)-(\d+)$/, "-$1.$2")
    .replace(/-\d{8}$/, "");
}
