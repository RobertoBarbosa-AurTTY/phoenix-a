import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Demand tickets: one Markdown note per demand in the Obsidian vault, so memory
 * holds only what was asked (scope) and how it was solved. Shared by the UI and
 * the tickets MCP server that Claude uses.
 */
export type TicketStatus = "pendente" | "finalizado" | "cancelado";
export const STATUSES: TicketStatus[] = ["pendente", "finalizado", "cancelado"];

export interface Ticket {
  id: number;
  title: string;
  status: TicketStatus;
  project: string;
  created: string;
  updated: string;
  scope: string;
  /** Solution when finished, reason when cancelled. */
  result: string;
  path: string;
}

/**
 * CTUI_TICKETS, else Claude/Tickets inside an existing Obsidian vault, else the app's own
 * data folder: Obsidian is optional, and no vault is created for someone who does not use it.
 */
export function ticketsDir(): string {
  if (process.env.CTUI_TICKETS) return process.env.CTUI_TICKETS;
  const vaults = [join(homedir(), "Obsidian Vault"), join(homedir(), "Documents", "Obsidian Vault")];
  const vault = vaults.find((v) => existsSync(v));
  if (vault) return join(vault, "Claude", "Tickets");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "claude-tui", "tickets");
}

/** Local date (YYYY-MM-DD), not UTC: late-evening tickets keep today's date. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Characters Obsidian or the filesystem refuse in a note name. */
const fileTitle = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);

const oneLine = (s: string) => s.replace(/\s*\n+\s*/g, " ").trim();

export function parseTicket(text: string, path: string): Ticket | undefined {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return undefined;
  const meta: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^\s*([\w-]+)\s*:\s*(.*?)\s*$/);
    if (kv) meta[kv[1]!] = kv[2]!;
  }
  const id = Number(meta.id);
  if (!id) return undefined;
  const body = m[2]!;
  const status = STATUSES.includes(meta.status as TicketStatus) ? (meta.status as TicketStatus) : "pendente";
  return {
    id,
    title: body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? `Ticket ${id}`,
    status,
    project: meta.projeto ?? "",
    created: meta.criado ?? "",
    updated: meta.atualizado ?? meta.criado ?? "",
    scope: body.match(/^\*\*Escopo:\*\*\s*(.*)$/m)?.[1]?.trim() ?? "",
    result: body.match(/^\*\*(?:Solução|Motivo):\*\*\s*(.*)$/m)?.[1]?.trim() ?? "",
    path,
  };
}

function render(t: Omit<Ticket, "path">): string {
  const lines = [
    "---",
    `id: ${t.id}`,
    `status: ${t.status}`,
    `projeto: ${t.project}`,
    `criado: ${t.created}`,
    `atualizado: ${t.updated}`,
    "tags: [ticket]",
    "---",
    `# ${t.title}`,
    "",
    `**Escopo:** ${t.scope}`,
  ];
  if (t.result) lines.push("", `**${t.status === "cancelado" ? "Motivo" : "Solução"}:** ${t.result}`);
  return lines.join("\n") + "\n";
}

const fileName = (id: number, title: string) => `T-${String(id).padStart(4, "0")} ${fileTitle(title) || "ticket"}.md`;

/** Every ticket, newest first; pass a project to keep only its tickets. */
export function listTickets(project?: string, dir = ticketsDir()): Ticket[] {
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return [];
  }
  const out: Ticket[] = [];
  for (const f of files) {
    try {
      const t = parseTicket(readFileSync(join(dir, f), "utf8"), join(dir, f));
      if (t && (!project || t.project === project)) out.push(t);
    } catch {
      // An unreadable note is skipped, not fatal.
    }
  }
  return out.sort((a, b) => b.id - a.id);
}

export function openTicket(title: string, scope: string, project: string, dir = ticketsDir()): Ticket {
  mkdirSync(dir, { recursive: true });
  const id = Math.max(0, ...listTickets(undefined, dir).map((t) => t.id)) + 1;
  const t = { id, title: oneLine(title), status: "pendente" as const, project, created: today(), updated: today(), scope: oneLine(scope), result: "" };
  const path = join(dir, fileName(id, t.title));
  writeFileSync(path, render(t));
  return { ...t, path };
}

/** Changes the status (and result line); a new title renames the note. */
export function updateTicket(
  id: number,
  change: { status?: TicketStatus; result?: string; title?: string; scope?: string },
  dir = ticketsDir(),
): Ticket | undefined {
  const t = listTickets(undefined, dir).find((x) => x.id === id);
  if (!t) return undefined;
  const next: Ticket = {
    ...t,
    status: change.status ?? t.status,
    title: change.title ? oneLine(change.title) : t.title,
    scope: change.scope !== undefined ? oneLine(change.scope) : t.scope,
    // Going back to pending drops the old solution unless a new one is given.
    result: change.result !== undefined ? oneLine(change.result) : change.status === "pendente" ? "" : t.result,
    updated: today(),
  };
  let path = t.path;
  if (next.title !== t.title) {
    path = join(dir, fileName(id, next.title));
    renameSync(t.path, path);
  }
  writeFileSync(path, render(next));
  return { ...next, path };
}

/** Appended to the system prompt: tickets are the only memory of a demand. */
export const TICKETS_PROMPT = [
  "Demand tickets: the user keeps a record of demands as tickets (tools mcp__tickets__*), stored as Markdown notes (usually in their Obsidian vault).",
  "When the user asks for a concrete piece of work (a fix, a feature, a change, an investigation with a deliverable),",
  "first call ticket_listar to see whether a pending ticket already covers it; if none does, call ticket_abrir once,",
  "with a short title and the scope in one or two sentences. Plain questions, explanations and chit-chat get no ticket.",
  "When the work is done, call ticket_status with status 'finalizado' and the solution in one sentence (what was changed and where).",
  "If the user drops the demand, use 'cancelado' with the reason. If it is blocked or partly done, leave it 'pendente'.",
  "The ticket is the only record of the demand: do not write other notes, logs or summaries about it to the vault or to memory.",
].join(" ");
