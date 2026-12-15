import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/**
 * Demand tickets: one Markdown note per demand in the Obsidian vault, so memory
 * holds only what was asked (scope) and how it was solved. Shared by the UI and
 * the tickets MCP server that Claude uses. The notes are also the local copy of
 * the tickets table in the sync database (lib/sync.ts).
 */
export type TicketStatus = "pendente" | "finalizado" | "cancelado";
export const STATUSES: TicketStatus[] = ["pendente", "finalizado", "cancelado"];

export interface Ticket {
  id: number;
  /** Stable identity in the sync database; the note name can change with the title. */
  uid: string;
  title: string;
  status: TicketStatus;
  project: string;
  /** Local date-time, YYYY-MM-DDTHH:MM (older notes may have only the date). */
  created: string;
  updated: string;
  /** When it was marked finalizado. */
  delivered?: string;
  /** Minutes from opening to delivery (wall clock). */
  minutes?: number;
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
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "phoenix-a", "tickets");
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Local date-time (YYYY-MM-DDTHH:MM), not UTC: Obsidian reads it as a date-time property. */
export const now = (d = new Date()) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/** Parses our date-times as local time (a bare date is midnight local). */
export function parseWhen(s: string): Date | undefined {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return undefined;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
}

const minutesBetween = (from: string, to: string) => {
  const a = parseWhen(from);
  const b = parseWhen(to);
  return a && b ? Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000)) : undefined;
};

/** 45 min, 3 h 10 min, 2 d 4 h. */
export function formatDuration(min: number): string {
  if (min < 60) return `${min} min`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`;
  const h = Math.floor((min % (24 * 60)) / 60);
  return `${Math.floor(min / (24 * 60))} d${h ? ` ${h} h` : ""}`;
}

/** "11/12 23:12" for the UI. */
export function shortWhen(s: string): string {
  const d = parseWhen(s);
  if (!d) return s;
  const time = /[T ]\d{2}:\d{2}/.test(s) ? ` ${pad2(d.getHours())}:${pad2(d.getMinutes())}` : "";
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}${time}`;
}

export interface TicketStats {
  delivered: number;
  average?: number;
  median?: number;
}

/** Resolution time of the finished tickets. */
export function ticketStats(tickets: Ticket[]): TicketStats {
  const mins = tickets.filter((t) => t.status === "finalizado" && t.minutes !== undefined).map((t) => t.minutes!).sort((a, b) => a - b);
  if (!mins.length) return { delivered: 0 };
  const mid = Math.floor(mins.length / 2);
  return {
    delivered: mins.length,
    average: Math.round(mins.reduce((a, b) => a + b, 0) / mins.length),
    median: mins.length % 2 ? mins[mid]! : Math.round((mins[mid - 1]! + mins[mid]!) / 2),
  };
}

/** Characters Obsidian or the filesystem refuse in a note name. */
const fileTitle = (s: string) => s.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);

const oneLine = (s: string) => s.replace(/\s*\n+\s*/g, " ").trim();

/** Notes written before the database existed have no uid: the file name stands in for it. */
export const legacyUid = (path: string) => `note:${basename(path)}`;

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
    uid: meta.uid || legacyUid(path),
    title: body.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? `Ticket ${id}`,
    status,
    project: meta.projeto ?? "",
    created: meta.criado ?? "",
    updated: meta.atualizado ?? meta.criado ?? "",
    delivered: status === "finalizado" ? meta.entregue || undefined : undefined,
    minutes: status === "finalizado" && meta.duracao_min !== undefined && meta.duracao_min !== "" ? Number(meta.duracao_min) : undefined,
    scope: body.match(/^\*\*Escopo:\*\*\s*(.*)$/m)?.[1]?.trim() ?? "",
    result: body.match(/^\*\*(?:Solução|Motivo):\*\*\s*(.*)$/m)?.[1]?.trim() ?? "",
    path,
  };
}

function render(t: Omit<Ticket, "path">): string {
  const lines = [
    "---",
    `id: ${t.id}`,
    `uid: ${t.uid}`,
    `status: ${t.status}`,
    `projeto: ${t.project}`,
    `criado: ${t.created}`,
    `atualizado: ${t.updated}`,
    ...(t.delivered ? [`entregue: ${t.delivered}`] : []),
    ...(t.minutes !== undefined ? [`duracao_min: ${t.minutes}`] : []),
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

/** Where the note for this ticket lives (also used when pulling a row from the database). */
export const ticketNotePath = (id: number, title: string, dir = ticketsDir()) => join(dir, fileName(id, title));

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

/** Gives the note at `path` the next free number (used by sync when two machines picked the same one). */
export function renumberTicket(path: string, dir = ticketsDir()): Ticket | undefined {
  const t = parseTicket(readFileSync(path, "utf8"), path);
  if (!t) return undefined;
  const id = Math.max(0, ...listTickets(undefined, dir).map((x) => x.id)) + 1;
  const { path: _old, ...rest } = t;
  const next = { ...rest, id };
  const moved = join(dir, fileName(id, t.title));
  writeFileSync(moved, render(next));
  unlinkSync(path);
  return { ...next, path: moved };
}

/** Writes (or rewrites) a ticket note, keeping its uid; used when pulling from the sync database. */
export function writeTicketNote(t: Ticket, dir = ticketsDir()): string {
  mkdirSync(dir, { recursive: true });
  const { path: _old, ...rest } = t;
  const path = join(dir, fileName(t.id, t.title));
  writeFileSync(path, render(rest));
  return path;
}

export function openTicket(title: string, scope: string, project: string, dir = ticketsDir()): Ticket {
  mkdirSync(dir, { recursive: true });
  const id = Math.max(0, ...listTickets(undefined, dir).map((t) => t.id)) + 1;
  const t = { id, uid: randomUUID(), title: oneLine(title), status: "pendente" as const, project, created: now(), updated: now(), scope: oneLine(scope), result: "" };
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
    updated: now(),
  };
  // Delivery time is stamped once, when it becomes finalizado; leaving that status clears it.
  if (next.status !== "finalizado") {
    next.delivered = undefined;
    next.minutes = undefined;
  } else if (t.status !== "finalizado" || !t.delivered) {
    next.delivered = next.updated;
    next.minutes = minutesBetween(t.created, next.updated);
  }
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
  "Demand tickets: the user keeps a record of demands as tickets (tools mcp__tickets__*), stored as Markdown notes (usually in their Obsidian vault) and saved in the sync database.",
  "When the user asks for a concrete piece of work (a fix, a feature, a change, an investigation with a deliverable),",
  "first call ticket_listar to see whether a pending ticket already covers it; if none does, call ticket_abrir once,",
  "with a short title and the scope in one or two sentences. Plain questions, explanations and chit-chat get no ticket.",
  "When the work is done, call ticket_status with status 'finalizado' and the solution in one sentence (what was changed and where).",
  "If the user drops the demand, use 'cancelado' with the reason. If it is blocked or partly done, leave it 'pendente'.",
  "The ticket is the only record of the demand: do not write other notes, logs or summaries about it to the vault or to memory.",
].join(" ");
