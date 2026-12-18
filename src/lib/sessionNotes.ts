/** Obsidian session notes (Claude/Sessoes): the saved record of a conversation. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface SessionNote {
  id: string;
  title: string;
  /** Full path of the project the session belonged to. */
  project: string;
  /** Local date-time, YYYY-MM-DDTHH:MM. */
  started: string;
  turns: number;
  path: string;
}

/** CTUI_SESSIONS, else Claude/Sessoes inside an existing Obsidian vault, else "". */
export function sessionsDir(): string {
  if (process.env.CTUI_SESSIONS) return process.env.CTUI_SESSIONS;
  const vaults = [join(homedir(), "Obsidian Vault"), join(homedir(), "Documents", "Obsidian Vault")];
  const vault = vaults.find((v) => existsSync(v));
  if (vault) return join(vault, "Claude", "Sessoes");
  return "";
}

export function parseSessionNote(text: string, path: string): SessionNote | undefined {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return undefined;
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (kv) meta[kv[1]!] = kv[2]!;
  }
  const id = meta.session_id;
  if (!id) return undefined;
  const body = m[2]!;
  return {
    id,
    title: body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "",
    project: meta.projeto ?? "",
    started: meta.inicio ?? "",
    turns: Number(meta.trocas) || 0,
    path,
  };
}

/** Every session note, newest first. */
export function listSessionNotes(): SessionNote[] {
  const dir = sessionsDir();
  if (!dir) return [];
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
  const out: SessionNote[] = [];
  for (const f of files) {
    try {
      const path = join(dir, f);
      const s = parseSessionNote(readFileSync(path, "utf8"), path);
      if (s) out.push(s);
    } catch {
      // An unreadable note is skipped, not fatal.
    }
  }
  return out.sort((a, b) => b.started.localeCompare(a.started));
}
