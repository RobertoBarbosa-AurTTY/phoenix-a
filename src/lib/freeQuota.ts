/**
 * SandBase free allows 200 requests per UTC day. A request is one call to the
 * model, including each tool round, so the counter lives on the local proxy
 * (src/proxy/server.ts) rather than on finished answers.
 *
 * The local file is the count of this machine; /sync also keeps it in the Neon
 * `free_usage` table (one row per day and machine) so it survives a reinstall and
 * the sum of every machine is what the cap and the status bar see (lib/sync.ts
 * collects it as SyncResult.free, and applySyncedFree feeds this module).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const FREE_DAILY_LIMIT = 200;
/** The status bar turns yellow here, while there is still room to finish the thought. */
export const FREE_WARN_AT = 160;

export interface FreeQuota {
  /** UTC day this count belongs to, YYYY-MM-DD. */
  day: string;
  /** Requests sent from this machine today. */
  used: number;
  /** Requests from the other machines today, as of the last sync. */
  others: number;
  /** What the cap and the bar count: this machine plus the others. */
  total: number;
}

export const freeQuotaFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "free-quota.json");

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Local clock time of the next UTC midnight, which is when SandBase resets the cap. */
export function freeResetLabel(now = new Date()): string {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return next.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

type Listener = (q: FreeQuota) => void;
const listeners = new Set<Listener>();

let memory: { day: string; used: number } | undefined;
let memoryFile = "";
/** Other machines' total for the day, as of the last sync. Memory only: the next sync refreshes it. */
let remote: { day: string; others: number } | undefined;

const othersFor = (day: string) => (remote?.day === day ? remote.others : 0);

export function subscribeFreeQuota(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function read(file: string, now: Date): { day: string; used: number } {
  const day = utcDay(now);
  if (memory && memoryFile === file && memory.day === day) return memory;
  let used = 0;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as Partial<FreeQuota>;
    if (saved.day === day && typeof saved.used === "number" && saved.used >= 0) used = Math.floor(saved.used);
  } catch {
    // Missing or half-written: the day starts at zero.
  }
  const q = { day, used };
  // A lookup of an older day must not wipe the newer count held in memory.
  if (!memory || memoryFile !== file || memory.day <= day) {
    memory = q;
    memoryFile = file;
  }
  return memoryFile === file && memory.day === day ? memory : q;
}

/** The local count plus what the other machines sent today (as of the last sync). */
const snap = (local: { day: string; used: number }): FreeQuota => {
  const others = othersFor(local.day);
  return { day: local.day, used: local.used, others, total: local.used + others };
};

export function freeQuota(now = new Date(), file = freeQuotaFile): FreeQuota {
  return snap(read(file, now));
}

/** What this machine alone sent today (the row that goes to the database). */
export function freeUsedLocal(now = new Date(), file = freeQuotaFile): FreeQuota {
  const q = read(file, now);
  return { ...snap(q), used: q.used, total: q.used };
}

/**
 * Other machines' counts for the day, straight from the database (summed without this one).
 * Call it after a sync; the cap check and the status bar then count every computer.
 */
export function setRemoteFreeUsage(day: string, others: number): FreeQuota | undefined {
  const clean = Math.max(0, Math.floor(others));
  if (remote?.day === day && remote.others === clean) return undefined;
  remote = { day, others: clean };
  const q = freeQuota();
  for (const fn of listeners) fn(q);
  return q;
}

/**
 * Adopts a count larger than this machine's (it was reinstalled, or a previous session
 * ended before the next sync): the file goes forward, never back.
 */
export function adoptFreeUsed(used: number, now = new Date(), file = freeQuotaFile): void {
  const q = read(file, now);
  if (used <= q.used) return;
  q.used = Math.floor(used);
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ day: q.day, used: q.used }) + "\n");
  } catch {
    // Same as a failed write in noteFreeRequest: the memory count still moves.
  }
}

/** Counts one model request. Listeners (the status bar) hear the new total. */
export function noteFreeRequest(now = new Date(), file = freeQuotaFile): FreeQuota {
  const q = read(file, now);
  q.used += 1;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ day: q.day, used: q.used }) + "\n");
  } catch {
    // The bar is a convenience; a failed write must not break the request.
  }
  const out = snap(q);
  for (const fn of listeners) fn(out);
  return out;
}

/**
 * What a sync pass brought from the database: this machine's row (restored after a
 * reinstall) and the sum of the other machines. Ignored when the day already turned.
 */
export function applySyncedFree(day: string, mine: number, others: number, now = new Date(), file = freeQuotaFile): FreeQuota | undefined {
  if (day !== utcDay(now)) return undefined;
  adoptFreeUsed(mine, now, file);
  return setRemoteFreeUsage(day, others);
}
