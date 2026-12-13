/**
 * SandBase free allows 200 requests per UTC day. A request is one call to the
 * model, including each tool round, so the counter lives on the local proxy
 * (src/proxy/server.ts) rather than on finished answers.
 *
 * The free agent also stops after FREE_TOOL_ROUNDS tool rounds in one message,
 * so a single task cannot spend the day.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const FREE_DAILY_LIMIT = 200;
/** The status bar turns yellow here, while there is still room to finish the thought. */
export const FREE_WARN_AT = 160;
/** Tool rounds allowed in one free-agent message. The round that reaches this stops the turn. */
export const FREE_TOOL_ROUNDS = 8;

export interface FreeQuota {
  /** UTC day this count belongs to, YYYY-MM-DD. */
  day: string;
  used: number;
}

export interface ToolBudget {
  rounds: number;
  stopped: boolean;
  /** Assistant message the current round belongs to, so parallel tools count once. */
  messageId?: string;
}

export const freeQuotaFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "free-quota.json");

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Local clock time of the next UTC midnight, which is when SandBase resets the cap. */
export function freeResetLabel(now = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return next.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

type Listener = (q: FreeQuota) => void;
const listeners = new Set<Listener>();

let memory: FreeQuota | undefined;
let memoryFile = "";

export function subscribeFreeQuota(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function read(file: string, now: Date): FreeQuota {
  const day = utcDay(now);
  if (memory && memoryFile === file && memory.day === day) return memory;
  let used = 0;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Partial<FreeQuota>;
    if (saved.day === day && typeof saved.used === "number" && saved.used >= 0) used = Math.floor(saved.used);
  } catch {
    // Missing or half-written: the day starts at zero.
  }
  const q: FreeQuota = { day, used };
  // A lookup of an older day must not wipe the newer count held in memory.
  if (!memory || memoryFile !== file || memory.day <= day) {
    memory = q;
    memoryFile = file;
  }
  return memoryFile === file && memory.day === day ? memory : q;
}

export function freeQuota(now = new Date(), file = freeQuotaFile): FreeQuota {
  return { ...read(file, now) };
}

/** Counts one model request. Listeners (the status bar) hear the new total. */
export function noteFreeRequest(now = new Date(), file = freeQuotaFile): FreeQuota {
  const q = read(file, now);
  q.used += 1;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(q) + "\n");
  } catch {
    // The bar is a convenience; a failed write must not break the request.
  }
  const snap = { ...q };
  for (const fn of listeners) fn(snap);
  return snap;
}

/**
 * First tool of an assistant message opens a round. More tools in that same
 * message do not. `stopped` stays set once the cap is hit.
 */
export function observeTool(b: ToolBudget, messageId: string): ToolBudget {
  if (b.stopped || b.messageId === messageId) return b;
  const rounds = b.rounds + 1;
  return { rounds, stopped: rounds >= FREE_TOOL_ROUNDS, messageId };
}
