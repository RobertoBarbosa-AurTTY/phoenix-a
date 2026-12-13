/**
 * Sync between the user's computers (personal, work, college) through a
 * Neon Postgres database. What syncs:
 * - the global settings in SYNCED_SETTINGS, each key with its own timestamp,
 *   so changes to different keys on two machines both survive;
 * - the .md files under the global agentes/ and orquestracao/ folders and
 *   the tickets folder;
 * - the usage history (append-only), for /gastos.
 * Everything else (tabs, sidebar, caches, API keys, conversations) stays
 * local. Without a connection file or network the app just keeps its files.
 *
 * Merge: three-way against what this machine saw at its last sync (the
 * "base", kept in ~/.local/state/phoenix-a/sync.json). Only one side changed
 * → that side wins. Both changed → the newer one wins; for agents and flows
 * the other version is kept as "<name> (conflito <machine>).md". A deleted
 * file stays in the database as a tombstone, so a machine that still has it
 * does not send it back.
 *
 * `SyncEngine` holds one machine's view (folders, state file, store); tests
 * run two engines against one memoryStore. The app uses `defaultEngine()`.
 */
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { globalAgentsDir } from "./agents.js";
import { globalFlowsDir } from "./flows.js";
import { type RemoteFile, type SyncStore, type UsageRow, pgStore } from "./syncStore.js";
import { configDir } from "./system.js";
import { listTickets, renumberTicket, ticketsDir } from "./tickets.js";
import { readUsage, usageFile } from "./usage.js";

/** Settings that follow the user to every machine (names as in AppState). */
export const SYNCED_SETTINGS = ["theme", "defaultModel", "effort", "details", "agent", "redact", "tickets", "prune"] as const;
export type SyncedKey = (typeof SYNCED_SETTINGS)[number];
export type SyncedSettings = Partial<Record<SyncedKey, unknown>>;

/** Folder name in the database → local folder. */
export type Root = "agentes" | "orquestracao" | "tickets";
/** Tickets carry an id inside: a conflict copy would duplicate it, so the newer version just wins. */
const KEEPS_CONFLICT_COPY: Record<Root, boolean> = { agentes: true, orquestracao: true, tickets: false };

export const neonUrlFile = join(configDir, "neon.url");
const defaultStateFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "sync.json");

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
  /** Lines of the usage file already uploaded. */
  usageSent?: number;
}

export interface SyncEnv {
  roots: Record<Root, string>;
  stateFile: string;
  usageFile: string;
  /** Opens the store; called lazily, again after a failure. */
  store: () => SyncStore;
  /** Clock for tests. */
  now?: () => Date;
  /** How a file deleted elsewhere is removed here (default: the desktop trash). */
  remove?: (file: string) => void;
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

const json = (v: unknown) => JSON.stringify(v ?? null);
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const conflictName = (path: string, machine: string) => path.replace(/\.md$/, ` (conflito ${machine}).md`);

interface LocalFile {
  path: string;
  file: string;
  content: string;
  hash: string;
  mtime: Date;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new Error("tempo esgotado")), ms))),
  ]);
}

export class SyncEngine {
  private state?: SyncState;
  private store?: SyncStore;

  constructor(private env: SyncEnv) {}

  private now() {
    return this.env.now?.() ?? new Date();
  }

  private loadState(): SyncState {
    if (this.state) return this.state;
    try {
      this.state = { files: {}, settings: {}, ...JSON.parse(readFileSync(this.env.stateFile, "utf8")) };
    } catch {
      this.state = { files: {}, settings: {} };
    }
    return this.state!;
  }

  private saveState(): void {
    try {
      mkdirSync(dirname(this.env.stateFile), { recursive: true });
      writeFileSync(this.env.stateFile, JSON.stringify(this.loadState(), null, 2));
    } catch {
      // Sync state is rebuilt by the next sync if lost.
    }
  }

  /** This computer's name in the database: chosen with /sync nome, else the hostname. */
  machineName(): string {
    return this.loadState().machine || hostname() || "este-pc";
  }

  machineNamed(): boolean {
    return Boolean(this.loadState().machine);
  }

  setMachineName(name: string): string | undefined {
    const clean = name.trim().toLowerCase().replace(/\s+/g, "-");
    if (!/^[\w.-]{1,32}$/.test(clean)) return "use só letras, números, ponto, hífen ou _ (até 32)";
    this.loadState().machine = clean;
    this.saveState();
    return undefined;
  }

  info(): { machine: string; lastSync?: string; peer?: { machine: string; at: string } } {
    const s = this.loadState();
    return { machine: this.machineName(), lastSync: s.lastSync, peer: s.peer };
  }

  /**
   * Called whenever the settings are saved: stamps the time of each local change, which decides
   * who wins when the same key changed on two machines between syncs.
   * Returns true if something changed since the last sync (worth syncing).
   */
  noteLocalSettings(values: SyncedSettings): boolean {
    const s = this.loadState();
    let dirty = false;
    let changed = false;
    for (const k of SYNCED_SETTINGS) {
      const v = json(values[k]);
      const st = (s.settings[k] ??= {});
      if (st.local !== v) {
        st.local = v;
        st.localAt = this.now().toISOString();
        changed = true;
        if (st.synced !== undefined && st.synced !== v) dirty = true;
      }
    }
    if (changed) this.saveState();
    return dirty;
  }

  // ---- local files

  private scanLocal(): Map<string, LocalFile> {
    const out = new Map<string, LocalFile>();
    for (const [root, dir] of Object.entries(this.env.roots)) {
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

  /** True when a local file or the usage log changed since the last sync (no network needed). */
  localChanged(): boolean {
    const s = this.loadState();
    const local = this.scanLocal();
    for (const [path, f] of local) if (s.files[path] !== f.hash) return true;
    for (const [path, h] of Object.entries(s.files)) if (h && !local.has(path)) return true;
    return readUsage(this.env.usageFile).length > (s.usageSent ?? 0);
  }

  private localPath(path: string) {
    const [root, ...rest] = path.split("/");
    const dir = this.env.roots[root as Root];
    return dir && rest.length === 1 ? join(dir, rest[0]!) : undefined;
  }

  private writeLocal(path: string, content: string) {
    const file = this.localPath(path);
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  /** A file deleted on another machine goes to the trash here (plain delete if gio is missing). */
  private removeLocal(path: string) {
    const file = this.localPath(path);
    if (!file || !existsSync(file)) return;
    if (this.env.remove) return this.env.remove(file);
    const r = spawnSync("gio", ["trash", file], { stdio: "ignore" });
    if (r.status !== 0) {
      try {
        unlinkSync(file);
      } catch {
        // Leave it; next sync tries again.
      }
    }
  }

  // ---- database

  private open(): SyncStore {
    return (this.store ??= this.env.store());
  }

  private async drop() {
    const old = this.store;
    this.store = undefined;
    await old?.close();
  }

  /** One full sync. Throws on network or database errors (local files are left as they were). */
  async sync(localSettings: SyncedSettings): Promise<SyncResult> {
    try {
      return await withTimeout(this.syncOnce(localSettings, 0), 60_000);
    } catch (err) {
      await this.drop();
      throw err;
    }
  }

  /** Usage rows since `since` from every machine (the store), after uploading this one's. */
  async usage(since: Date): Promise<UsageRow[]> {
    try {
      const db = this.open();
      await withTimeout(db.ensure(), 30_000);
      await withTimeout(this.pushUsage(db), 30_000);
      this.saveState();
      return await withTimeout(db.getUsage(since), 30_000);
    } catch (err) {
      await this.drop();
      throw err;
    }
  }

  private async pushUsage(db: SyncStore): Promise<number> {
    const s = this.loadState();
    const rows = readUsage(this.env.usageFile);
    const sent = Math.min(s.usageSent ?? 0, rows.length);
    const fresh = rows.slice(sent);
    if (!fresh.length) return 0;
    await db.putUsage(fresh);
    s.usageSent = rows.length;
    return fresh.length;
  }

  private async syncOnce(localSettings: SyncedSettings, depth: number): Promise<SyncResult> {
    const db = this.open();
    await db.ensure();
    const s = this.loadState();
    const me = this.machineName();
    const result: SyncResult = { settings: {}, pulled: { agentes: 0, orquestracao: 0, tickets: 0 }, pushed: 0, conflicts: [] };
    let peer: { machine: string; at: Date } | undefined;
    const seePeer = (machine: string, at: Date) => {
      if (machine !== me && (!peer || at > peer.at)) peer = { machine, at };
    };

    // ---- settings
    const remoteSettings = new Map((await db.getSettings()).map((r) => [r.key, r]));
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
        await db.putSetting({ key: k, value: local, updated_at: new Date(st.localAt ?? this.now()), machine: me });
        st.synced = local;
        result.pushed++;
      } else if (remoteChanged) {
        result.settings[k] = JSON.parse(remote!);
        st.synced = st.local = remote;
      }
    }

    // ---- files
    const remote = new Map((await db.getFiles()).map((r) => [r.path, r]));
    const local = this.scanLocal();
    const paths = new Set([...local.keys(), ...remote.keys(), ...Object.keys(s.files)]);

    const push = async (path: string, content: string | null, expected: string | null | undefined, at: Date): Promise<boolean> => {
      const hash = content === null ? null : hashOf(content);
      const ok = await db.putFile({ path, content, hash, updated_at: at, deleted: content === null, machine: me }, expected);
      if (!ok) return false; // someone wrote meanwhile: the next sync sorts it out
      s.files[path] = hash;
      result.pushed++;
      return true;
    };
    const pull = (path: string, r: RemoteFile) => {
      if (r.deleted || r.content === null) this.removeLocal(path);
      else this.writeLocal(path, r.content);
      s.files[path] = r.deleted ? null : r.hash;
      result.pulled[path.split("/")[0] as Root]++;
    };

    for (const path of paths) {
      if (!this.localPath(path)) continue;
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
        await push(path, l?.content ?? null, R, this.now());
      } else if (L === null) {
        // Both changed, and one side is a deletion: the edit wins, so nothing is lost.
        pull(path, r!);
      } else if (R === null) {
        await push(path, l!.content, R, l!.mtime);
      } else {
        const localNewer = l!.mtime > r!.updated_at;
        const root = path.split("/")[0] as Root;
        if (KEEPS_CONFLICT_COPY[root]) {
          const loserMachine = localNewer ? r!.machine : me;
          const loserContent = localNewer ? r!.content! : l!.content;
          const copy = conflictName(path, loserMachine);
          this.writeLocal(copy, loserContent);
          await push(copy, loserContent, remote.get(copy)?.hash, this.now());
          result.conflicts.push(copy);
        }
        if (localNewer) await push(path, l!.content, R, l!.mtime);
        else pull(path, r!);
      }
    }

    result.pushed += await this.pushUsage(db);
    await db.touchMachine(me);
    s.lastSync = this.now().toISOString();
    if (peer) s.peer = { machine: peer.machine, at: peer.at.toISOString() };
    this.saveState();

    // Two machines opened a ticket with the same number while apart: the one written here gets a new number.
    if (depth < 3 && this.fixTicketIds(remote, me)) {
      const again = await this.syncOnce(localSettings, depth + 1);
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
  private fixTicketIds(remote: Map<string, RemoteFile>, me: string): boolean {
    const dir = this.env.roots.tickets;
    const byId = new Map<number, string[]>();
    for (const t of listTickets(undefined, dir)) {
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
        renumberTicket(file, dir);
        changed = true;
      }
    }
    return changed;
  }
}

// ---- the app's engine

let engine: SyncEngine | undefined;

export function defaultEngine(): SyncEngine {
  return (engine ??= new SyncEngine({
    roots: { agentes: globalAgentsDir, orquestracao: globalFlowsDir, tickets: ticketsDir() },
    stateFile: defaultStateFile,
    usageFile,
    store: () => pgStore(readFileSync(neonUrlFile, "utf8").trim()),
  }));
}

export const syncConfigured = () => existsSync(neonUrlFile);
export const machineName = () => defaultEngine().machineName();
