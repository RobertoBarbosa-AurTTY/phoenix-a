/**
 * Sync between the user's computers (personal, work, college) through a
 * Neon Postgres database. What syncs:
 * - the global settings in SYNCED_SETTINGS, each key with its own timestamp,
 *   so changes to different keys on two machines both survive;
 * - the .md files under the global agentes/ and orquestracao/ folders and
 *   the tickets folder.
 * Everything else (tabs, sidebar, caches, API keys, conversations) stays
 * local. Without a connection file or network the app just keeps its files.
 *
 * Merge: three-way against what this machine saw at its last sync (the
 * "base", kept in ~/.local/state/phoenix-a/sync.json). Only one side changed
 * → that side wins. Both changed → the newer one wins; for agents and flows
 * the other version is kept as "<name> (conflito <machine>).md". A deleted
 * file stays in the database as a tombstone, so a machine that still has it
 * does not send it back.
 */
import { SQL } from "bun";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { globalAgentsDir } from "./agents.js";
import { globalFlowsDir } from "./flows.js";
import { configDir } from "./system.js";
import { renumberTicket, ticketsDir, listTickets } from "./tickets.js";

/** Settings that follow the user to every machine (names as in AppState). */
export const SYNCED_SETTINGS = ["theme", "defaultModel", "effort", "details", "agent", "redact", "tickets"] as const;
export type SyncedKey = (typeof SYNCED_SETTINGS)[number];
export type SyncedSettings = Partial<Record<SyncedKey, unknown>>;

/** Folder name in the database → local folder. */
type Root = "agentes" | "orquestracao" | "tickets";
const roots = (): Record<Root, string> => ({ agentes: globalAgentsDir, orquestracao: globalFlowsDir, tickets: ticketsDir() });
/** Tickets carry an id inside: a conflict copy would duplicate it, so the newer version just wins. */
const KEEPS_CONFLICT_COPY: Record<Root, boolean> = { agentes: true, orquestracao: true, tickets: false };

export const neonUrlFile = join(configDir, "neon.url");
const stateFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "sync.json");

interface SettingState {
  /** Value (JSON) both sides agreed on at the last sync. */
  synced?: string;
  /** Last value seen locally, and when it changed. */
  local?: string;
  localAt?: string;
}

interface SyncState {
  machine?: string;
  lastSync?: string;
  /** The other machine that last wrote something, and when. */
  peer?: { machine: string; at: string };
  /** "agentes/tutor.md" → hash at the last sync (null = known deleted). */
  files: Record<string, string | null>;
  settings: Partial<Record<SyncedKey, SettingState>>;
}

let cached: SyncState | undefined;

function loadState(): SyncState {
  if (cached) return cached;
  try {
    cached = { files: {}, settings: {}, ...JSON.parse(readFileSync(stateFile, "utf8")) };
  } catch {
    cached = { files: {}, settings: {} };
  }
  return cached!;
}

function saveState(): void {
  try {
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify(loadState(), null, 2));
  } catch {
    // Sync state is rebuilt by the next sync if lost.
  }
}

/** This computer's name in the database: chosen with /sync nome, else the hostname. */
export function machineName(): string {
  return loadState().machine || hostname() || "este-pc";
}

export const machineNamed = () => Boolean(loadState().machine);

export function setMachineName(name: string): string | undefined {
  const clean = name.trim().toLowerCase().replace(/\s+/g, "-");
  if (!/^[\w.-]{1,32}$/.test(clean)) return "use só letras, números, ponto, hífen ou _ (até 32)";
  loadState().machine = clean;
  saveState();
  return undefined;
}

export function syncInfo(): { machine: string; lastSync?: string; peer?: { machine: string; at: string } } {
  const s = loadState();
  return { machine: machineName(), lastSync: s.lastSync, peer: s.peer };
}

export const syncConfigured = () => existsSync(neonUrlFile);

const json = (v: unknown) => JSON.stringify(v ?? null);

/**
 * Called whenever the settings are saved: stamps the time of each local change, which decides
 * who wins when the same key changed on two machines between syncs.
 * Returns true if something changed since the last sync (worth syncing).
 */
export function noteLocalSettings(values: SyncedSettings): boolean {
  const s = loadState();
  let dirty = false;
  for (const k of SYNCED_SETTINGS) {
    const v = json(values[k]);
    const st = (s.settings[k] ??= {});
    if (st.local !== v) {
      st.local = v;
      st.localAt = new Date().toISOString();
      if (st.synced !== undefined && st.synced !== v) dirty = true;
    }
  }
  if (dirty) saveState();
  return dirty;
}

// ---- local files

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

interface LocalFile {
  path: string;
  file: string;
  content: string;
  hash: string;
  mtime: Date;
}

function scanLocal(): Map<string, LocalFile> {
  const out = new Map<string, LocalFile>();
  for (const [root, dir] of Object.entries(roots())) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".md") || name.startsWith(".")) continue;
      const file = join(dir, name);
      try {
        const st = statSync(file);
        if (!st.isFile() || st.size > 512 * 1024) continue;
        const content = readFileSync(file, "utf8");
        out.set(`${root}/${name}`, { path: `${root}/${name}`, file, content, hash: hashOf(content), mtime: st.mtime });
      } catch {
        // Unreadable: skip it this round.
      }
    }
  }
  return out;
}

/** True when a local file differs from what the last sync left (no network needed). */
export function localFilesChanged(): boolean {
  const s = loadState();
  const local = scanLocal();
  for (const [path, f] of local) if (s.files[path] !== f.hash) return true;
  for (const [path, h] of Object.entries(s.files)) if (h && !local.has(path)) return true;
  return false;
}

const localPath = (path: string) => {
  const [root, ...rest] = path.split("/");
  const dir = roots()[root as Root];
  return dir && rest.length === 1 ? join(dir, rest[0]!) : undefined;
};

function writeLocal(path: string, content: string) {
  const file = localPath(path);
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** A file deleted on another machine goes to the trash here (plain delete if gio is missing). */
function removeLocal(path: string) {
  const file = localPath(path);
  if (!file || !existsSync(file)) return;
  const r = spawnSync("gio", ["trash", file], { stdio: "ignore" });
  if (r.status !== 0) {
    try {
      unlinkSync(file);
    } catch {
      // Leave it; next sync tries again.
    }
  }
}

const conflictName = (path: string, machine: string) => path.replace(/\.md$/, ` (conflito ${machine}).md`);

// ---- database

let db: SQL | undefined;
let schemaReady = false;

function connect(): SQL {
  if (db) return db;
  const url = readFileSync(neonUrlFile, "utf8").trim();
  // One short-lived connection: Neon suspends the database when nobody is connected.
  // prepare: false — the "-pooler" endpoint is PgBouncer, which shares prepared statements
  // between clients ("cached plan must not change result type" after a schema change).
  db = new SQL({ url, max: 1, idleTimeout: 20, connectionTimeout: 15, prepare: false });
  return db;
}

async function dropConnection() {
  const old = db;
  db = undefined;
  schemaReady = false;
  await old?.close().catch(() => {});
}

async function ensureSchema(sql: SQL) {
  if (schemaReady) return;
  await sql`create table if not exists settings (
    key text primary key, value text not null, updated_at timestamptz not null, machine text not null)`;
  await sql`create table if not exists files (
    path text primary key, content text, hash text, updated_at timestamptz not null,
    deleted boolean not null default false, machine text not null)`;
  await sql`create table if not exists machines (name text primary key, last_sync timestamptz)`;
  schemaReady = true;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("tempo esgotado")), ms))]);
}

interface RemoteFile {
  path: string;
  content: string | null;
  hash: string | null;
  updated_at: Date;
  deleted: boolean;
  machine: string;
}

export interface SyncResult {
  /** Settings that came from another machine (apply them to the app). */
  settings: SyncedSettings;
  /** Files written or removed here, by folder. */
  pulled: Record<Root, number>;
  pushed: number;
  /** Conflict copies made (their paths). */
  conflicts: string[];
}

/** One full sync. Throws on network or database errors (local files are left as they were). */
export async function runSync(localSettings: SyncedSettings): Promise<SyncResult> {
  if (!syncConfigured()) throw new Error("sem banco configurado");
  try {
    return await withTimeout(syncOnce(localSettings), 60_000);
  } catch (err) {
    await dropConnection();
    throw err;
  }
}

async function syncOnce(localSettings: SyncedSettings): Promise<SyncResult> {
  const sql = connect();
  await ensureSchema(sql);
  const s = loadState();
  const me = machineName();
  const result: SyncResult = { settings: {}, pulled: { agentes: 0, orquestracao: 0, tickets: 0 }, pushed: 0, conflicts: [] };
  let peer: { machine: string; at: Date } | undefined;
  const seePeer = (machine: string, at: Date) => {
    if (machine !== me && (!peer || at > peer.at)) peer = { machine, at };
  };

  // ---- settings
  // value = the setting as JSON text.
  const remoteSettings = new Map<string, { value: string; updated_at: Date; machine: string }>();
  for (const r of await sql`select key, value, updated_at, machine from settings`) remoteSettings.set(r.key, r);
  for (const k of SYNCED_SETTINGS) {
    const st = (s.settings[k] ??= {});
    const local = json(localSettings[k]);
    const r = remoteSettings.get(k);
    const remote = r?.value;
    if (r) seePeer(r.machine, r.updated_at);
    if (remote === local) {
      st.synced = local;
      continue;
    }
    // First sync on this machine with a value already in the database: adopt it.
    const localChanged = st.synced === undefined ? remote === undefined : local !== st.synced;
    const remoteChanged = remote !== undefined && remote !== st.synced;
    let push = localChanged && !remoteChanged;
    if (localChanged && remoteChanged) push = new Date(st.localAt ?? 0) > r!.updated_at;
    if (push) {
      const at = new Date(st.localAt ?? Date.now());
      await sql`insert into settings (key, value, updated_at, machine) values (${k}, ${local}, ${at}, ${me})
        on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at, machine = excluded.machine`;
      st.synced = local;
      result.pushed++;
    } else if (remoteChanged) {
      result.settings[k] = JSON.parse(r!.value);
      st.synced = st.local = remote;
    }
  }

  // ---- files
  const remote = new Map<string, RemoteFile>();
  for (const r of await sql`select path, content, hash, updated_at, deleted, machine from files`) remote.set(r.path, r as RemoteFile);
  const local = scanLocal();
  const paths = new Set([...local.keys(), ...remote.keys(), ...Object.keys(s.files)]);

  /** Upsert only if the row still has the hash we read (someone may have written meanwhile). */
  const push = async (path: string, content: string | null, expected: string | null | undefined, at: Date): Promise<boolean> => {
    const hash = content === null ? null : hashOf(content);
    const rows = await sql`insert into files (path, content, hash, updated_at, deleted, machine)
      values (${path}, ${content}, ${hash}, ${at}, ${content === null}, ${me})
      on conflict (path) do update set content = excluded.content, hash = excluded.hash, updated_at = excluded.updated_at,
        deleted = excluded.deleted, machine = excluded.machine
      where files.hash is not distinct from ${expected ?? null}
      returning path`;
    if (!rows.length) return false;
    s.files[path] = hash;
    result.pushed++;
    return true;
  };
  const pull = (path: string, r: RemoteFile) => {
    if (r.deleted || r.content === null) removeLocal(path);
    else writeLocal(path, r.content);
    s.files[path] = r.deleted ? null : r.hash;
    const root = path.split("/")[0] as Root;
    if (root in result.pulled) result.pulled[root]++;
  };

  for (const path of paths) {
    if (!localPath(path)) continue;
    const l = local.get(path);
    const r = remote.get(path);
    const L = l?.hash ?? null;
    const R = r ? (r.deleted ? null : r.hash) : null;
    const B = s.files[path] ?? null;
    if (r) seePeer(r.machine, r.updated_at);
    if (L === R) {
      if (L === null && !r) delete s.files[path];
      else s.files[path] = L;
      continue;
    }
    const localChanged = L !== B;
    const remoteChanged = R !== B;
    if (!localChanged && remoteChanged) {
      pull(path, r!);
    } else if (localChanged && !remoteChanged) {
      await push(path, l?.content ?? null, r ? R : undefined, new Date());
    } else {
      // Both changed. A deletion loses to an edit: nothing is lost that way.
      if (L === null) pull(path, r!);
      else if (R === null) await push(path, l!.content, r ? R : undefined, l!.mtime);
      else {
        const localNewer = l!.mtime > r!.updated_at;
        const root = path.split("/")[0] as Root;
        if (KEEPS_CONFLICT_COPY[root]) {
          const loserMachine = localNewer ? r!.machine : me;
          const loserContent = localNewer ? r!.content! : l!.content;
          const copy = conflictName(path, loserMachine);
          writeLocal(copy, loserContent);
          await push(copy, loserContent, remote.get(copy)?.hash ?? undefined, new Date());
          result.conflicts.push(copy);
        }
        if (localNewer) await push(path, l!.content, R, l!.mtime);
        else pull(path, r!);
      }
    }
  }

  await sql`insert into machines (name, last_sync) values (${me}, now())
    on conflict (name) do update set last_sync = excluded.last_sync`;
  s.lastSync = new Date().toISOString();
  if (peer) s.peer = { machine: peer.machine, at: peer.at.toISOString() };
  saveState();

  // Two machines opened a ticket with the same number while apart: the one written here gets a new number.
  if (fixTicketIds(remote, me)) {
    const again = await syncOnce(localSettings);
    again.settings = { ...result.settings, ...again.settings };
    for (const k of Object.keys(again.pulled) as Root[]) again.pulled[k] += result.pulled[k];
    again.pushed += result.pushed;
    again.conflicts.unshift(...result.conflicts);
    return again;
  }
  return result;
}

/**
 * For each ticket number used by more than one note, the first file name (sorted) keeps it;
 * the others are renumbered, but only by the machine that last wrote them, so two machines
 * never renumber the same note. Returns true if something was renumbered.
 */
function fixTicketIds(remote: Map<string, RemoteFile>, me: string): boolean {
  const byId = new Map<number, string[]>();
  for (const t of listTickets()) {
    const list = byId.get(t.id) ?? [];
    list.push(t.path);
    byId.set(t.id, list);
  }
  let changed = false;
  for (const files of byId.values()) {
    if (files.length < 2) continue;
    files.sort();
    for (const file of files.slice(1)) {
      const name = file.slice(file.lastIndexOf("/") + 1);
      const owner = remote.get(`tickets/${name}`)?.machine ?? me;
      if (owner !== me) continue;
      renumberTicket(file);
      changed = true;
    }
  }
  return changed;
}
