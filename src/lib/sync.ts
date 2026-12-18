/**
 * Sync between the user's computers (personal, work, college) through a
 * Neon Postgres database. What syncs:
 * - the global settings in SYNCED_SETTINGS, each key with its own timestamp,
 *   so changes to different keys on two machines both survive;
 * - the .md files under the global agents/ and flows/ folders;
 * - the tickets table (the local ticket notes are its offline copy);
 * - the usage history (append-only), for /spending.
 * Everything else (tabs, sidebar, caches, API keys, conversations) stays
 * local. Without a connection file or network the app just keeps its files.
 *
 * Merge: three-way against what this machine saw at its last sync (the
 * "base", kept in ~/.local/state/phoenix-a/sync.json). Only one side changed
 * → that side wins. Both changed → the newer one wins; for agents and flows
 * the other version is kept as "<name> (conflict <machine>).md". A deleted
 * file stays in the database as a tombstone, so a machine that still has it
 * does not send it back.
 *
 * `SyncEngine` holds one machine's view (folders, state file, store); tests
 * run two engines against one memoryStore. The app uses `defaultEngine()`.
 */
import { migrateRemote } from "./migrate.js";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { globalAgentsDir } from "./agents.js";
import { globalFlowsDir } from "./flows.js";
import { freeQuotaFile, freeUsedLocal, utcDay } from "./freeQuota.js";
import { SECRET_FILES, decryptSecret, encryptSecret, secretHash, secretKey } from "./secrets.js";
import { type RemoteFile, type RemoteTicket, type SyncStore, type UsageRow, pgStore } from "./syncStore.js";
import { configDir } from "./system.js";
import {
  type Ticket,
  type TicketStatus,
  legacyUid,
  listTickets,
  parseTicket,
  parseWhen,
  renumberTicket,
  ticketNotePath,
  ticketsDir,
  writeTicketNote,
} from "./tickets.js";
import { readUsage, usageFile } from "./usage.js";

/** Settings that follow the user to every machine (names as in AppState). */
export const SYNCED_SETTINGS = ["theme", "defaultModel", "effort", "details", "agent", "redact", "tickets", "prune"] as const;
export type SyncedKey = (typeof SYNCED_SETTINGS)[number];
export type SyncedSettings = Partial<Record<SyncedKey, unknown>>;

/** Folder name in the database → local folder. */
export type Root = "agents" | "flows" | "tickets";
/** Tickets carry an id inside: a conflict copy would duplicate it, so the newer version just wins. */
const KEEPS_CONFLICT_COPY: Record<Root, boolean> = { agents: true, flows: true, tickets: false };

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
  /** "agents/tutor.md" → hash at the last sync (null = known deleted). */
  files: Record<string, string | null>;
  /** Ticket uid → note content hash at the last sync, to tell who changed what. */
  tickets?: Record<string, string>;
  settings: Partial<Record<SyncedKey, SettingState>>;
  /** Lines of the usage file already uploaded. */
  usageSent?: number;
  /** API key file → HMAC of its text at the last sync. */
  secrets?: Record<string, string>;
}

export interface SyncEnv {
  roots: Record<Root, string>;
  stateFile: string;
  usageFile: string;
  /** Local free-quota file (tests point it at a temp dir). */
  freeFile?: string;
  /** Opens the store; called lazily, again after a failure. */
  store: () => SyncStore;
  /** Clock for tests. */
  now?: () => Date;
  /** How a file deleted elsewhere is removed here (default: the desktop trash). */
  remove?: (file: string) => void;
  /** API key files (lib/secrets.ts): their folder, and the text the encryption key comes from. */
  secrets?: { dir: string; passphrase: () => string };
}

export interface SyncResult {
  /** Settings that came from another machine (apply them to the app). */
  settings: SyncedSettings;
  /** Files written or removed here, by folder. */
  pulled: Record<Root, number>;
  pushed: number;
  /** Conflict copies made (their paths). */
  conflicts: string[];
  /** The free daily cap seen in the database: this machine's row, and the other machines' sum. */
  free?: { day: string; mine: number; others: number };
  /** API key files written here, and those that could not be decrypted (another neon.url). */
  secrets?: { pulled: number; failed: string[] };
}

const json = (v: unknown) => JSON.stringify(v ?? null);
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const conflictName = (path: string, machine: string) => path.replace(/\.md$/, ` (conflict ${machine}).md`);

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
      this.state = { files: {}, settings: {}, tickets: {}, ...JSON.parse(readFileSync(this.env.stateFile, "utf8")) };
    } catch {
      this.state = { files: {}, settings: {}, tickets: {} };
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
    if (!/^[\w.-]{1,32}$/.test(clean)) return "use only letters, digits, dot, hyphen or _ (up to 32)";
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
      if (root === "tickets") continue; // tickets have their own table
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
    for (const [path, h] of Object.entries(s.files)) if (h && !path.startsWith("tickets/") && !local.has(path)) return true;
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
      return await withTimeout(this.syncOnce(localSettings), 60_000);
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

  /**
   * The free daily cap: this machine's count for the UTC day goes up, every machine's
   * sum comes back. A reinstall gets its old row back as `mine`; the same day only, so a
   * count never crosses midnight.
   */
  private async syncFree(db: SyncStore, me: string): Promise<SyncResult["free"]> {
    const now = this.now();
    const day = utcDay(now);
    const mine = freeUsedLocal(now, this.env.freeFile ?? freeQuotaFile).used;
    await db.addFreeUsage(day, me, mine);
    const rows = await db.getFreeUsage(day);
    const total = rows.reduce((n, r) => n + r.used, 0);
    const saved = rows.find((r) => r.machine === me)?.used ?? mine;
    return { day, mine: Math.max(mine, saved), others: total - Math.max(mine, saved) };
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

  private async syncOnce(localSettings: SyncedSettings): Promise<SyncResult> {
    const db = this.open();
    await db.ensure();
    const s = this.loadState();
    const me = this.machineName();
    await migrateRemote(db, me, this.now());
    const result: SyncResult = { settings: {}, pulled: { agents: 0, flows: 0, tickets: 0 }, pushed: 0, conflicts: [] };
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
    // Ticket notes moved to their own table: forget what the file sync kept of them.
    for (const path of Object.keys(s.files)) if (path.startsWith("tickets/")) delete s.files[path];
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
      if (path.startsWith("tickets/")) continue;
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
    result.free = await this.syncFree(db, me);
    if (this.env.secrets) {
      const sec = await this.syncSecrets(db, me, this.env.secrets);
      result.pushed += sec.pushed;
      result.secrets = { pulled: sec.pulled, failed: sec.failed };
    }
    const tickets = await this.syncTickets(db, me);
    result.pushed += tickets.pushed;
    result.pulled.tickets += tickets.pulled;
    await db.touchMachine(me);
    s.lastSync = this.now().toISOString();
    if (peer) s.peer = { machine: peer.machine, at: peer.at.toISOString() };
    this.saveState();
    return result;
  }

  /**
   * API key files ↔ secrets table, encrypted. A file missing on one side is copied from the
   * other (a deletion never travels: losing a key is worse than keeping one); when both
   * changed since the last sync, the newer wins. Written here with mode 600.
   */
  private async syncSecrets(db: SyncStore, me: string, cfg: NonNullable<SyncEnv["secrets"]>) {
    const key = secretKey(cfg.passphrase());
    const base = (this.loadState().secrets ??= {});
    const remote = new Map((await db.getSecrets()).map((r) => [r.name, r]));
    let pushed = 0;
    let pulled = 0;
    const failed: string[] = [];
    for (const name of SECRET_FILES) {
      const file = join(cfg.dir, name);
      const text = existsSync(file) ? readFileSync(file, "utf8") : undefined;
      const L = text?.trim() ? secretHash(key, text) : undefined;
      const r = remote.get(name);
      if (L === r?.hash) {
        if (L) base[name] = L;
        continue;
      }
      const pull = !L || (r && (L === base[name] || (r.hash !== base[name] && r.updated_at > statSync(file).mtime)));
      if (pull && r) {
        let clear: string;
        try {
          clear = decryptSecret(key, r.cipher);
        } catch {
          failed.push(name);
          continue;
        }
        mkdirSync(cfg.dir, { recursive: true });
        writeFileSync(file, clear, { mode: 0o600 });
        chmodSync(file, 0o600);
        base[name] = r.hash;
        pulled++;
      } else if (L) {
        await db.putSecret({ name, cipher: encryptSecret(key, text!), hash: L, updated_at: statSync(file).mtime, machine: me });
        base[name] = L;
        pushed++;
      }
    }
    return { pushed, pulled, failed };
  }

  /**
   * Ticket notes ↔ tickets table. uid is the key (a title change is just an update); the
   * content hash seen at the last sync tells who changed what, so a hand edit in Obsidian
   * is not lost. Ties on `atualizado` go to the machine that wrote the row.
   */
  private async syncTickets(db: SyncStore, me: string): Promise<{ pushed: number; pulled: number }> {
    const dir = this.env.roots.tickets;
    const s = this.loadState();
    const base = (s.tickets ??= {});
    let pushed = 0;
    let pulled = 0;
    const remote = new Map((await db.getTickets()).map((r) => [r.uid, r]));

    /** A pulled row becomes the local note; a legacy note without uid gets it written. */
    const pullNote = (r: RemoteTicket): RemoteTicket => {
      // Two different tickets with the same id and title would share a file: move this one up.
      let id = r.id;
      for (;;) {
        const p = ticketNotePath(id, r.title, dir);
        const cur = existsSync(p) ? parseTicket(readFileSync(p, "utf8"), p) : undefined;
        if (!cur || cur.uid === r.uid) break;
        id++;
      }
      if (id !== r.id) {
        const moved = { ...r, id };
        writeTicketNote(ticketFromRemote(moved), dir);
        const content = readFileSync(ticketNotePath(id, r.title, dir), "utf8");
        base[r.uid] = hashOf(content);
        return { ...moved, content };
      }
      mkdirSync(dir, { recursive: true });
      const path = ticketNotePath(id, r.title, dir);
      writeFileSync(path, r.content);
      if (parseTicket(r.content, path)?.uid !== r.uid) writeTicketNote(ticketFromRemote(r), dir);
      const old = listTickets(undefined, dir).find((t) => t.uid === r.uid && t.path !== path);
      if (old) unlinkSync(old.path); // the title changed: the old note goes away
      const content = readFileSync(path, "utf8");
      base[r.uid] = hashOf(content);
      return content === r.content ? r : { ...r, content };
    };

    // What is new here, or newer in the database, comes down as a note.
    const local = new Map(listTickets(undefined, dir).map((t) => [t.uid, t]));
    for (const r of remote.values()) {
      const l = local.get(r.uid);
      const decision = l ? decideTicket(readFileSync(l.path, "utf8"), l, r, base[r.uid], me) : "pull";
      if (decision !== "pull") continue;
      const pulledRow = pullNote(r);
      pulled++;
      if (pulledRow.id !== r.id || pulledRow.content !== r.content) {
        await db.putTicket(remoteTicket(ticketFromRemote(pulledRow), me, this.now(), pulledRow.content));
        remote.set(r.uid, pulledRow);
        pushed++;
      }
    }

    // New notes, and notes that changed after the last sync, go up.
    for (const raw of listTickets(undefined, dir)) {
      let t = raw;
      if (t.uid === legacyUid(t.path)) {
        // Persist the uid (and the canonical note name) before the note travels.
        const path = writeTicketNote(t, dir);
        if (path !== t.path) unlinkSync(t.path);
        t = { ...t, path };
      }
      const content = readFileSync(t.path, "utf8");
      const r = remote.get(t.uid);
      if (!r || decideTicket(content, t, r, base[t.uid], me) === "push") {
        await db.putTicket(remoteTicket(t, me, this.now(), content));
        base[t.uid] = hashOf(content);
        pushed++;
      }
    }

    // Two machines picked the same number while apart: the smaller uid keeps it, the rest move up.
    for (const t of this.renumberDuplicates(dir)) {
      const content = readFileSync(t.path, "utf8");
      await db.putTicket(remoteTicket(t, me, this.now(), content));
      base[t.uid] = hashOf(content);
      pushed++;
    }
    return { pushed, pulled };
  }

  /** Deterministic renumbering, so every machine picks the same winner for a number. */
  private renumberDuplicates(dir: string): Ticket[] {
    const byId = new Map<number, Ticket[]>();
    for (const t of listTickets(undefined, dir)) {
      const list = byId.get(t.id);
      if (list) list.push(t);
      else byId.set(t.id, [t]);
    }
    const moved: Ticket[] = [];
    for (const list of byId.values()) {
      if (list.length < 2) continue;
      list.sort((a, b) => a.uid.localeCompare(b.uid));
      for (const t of list.slice(1)) {
        const next = renumberTicket(t.path, dir);
        if (next) moved.push(next);
      }
    }
    return moved;
  }
}

const ticketFromRemote = (r: RemoteTicket): Ticket => ({
  id: r.id,
  uid: r.uid,
  title: r.title,
  status: r.status as TicketStatus,
  project: r.project,
  created: r.created,
  updated: r.updated,
  delivered: r.delivered ?? undefined,
  minutes: r.minutes ?? undefined,
  scope: r.scope,
  result: r.result,
  path: "",
});

const remoteTicket = (t: Ticket, machine: string, at: Date, content: string): RemoteTicket => ({
  uid: t.uid,
  id: t.id,
  project: t.project,
  title: t.title,
  status: t.status,
  scope: t.scope,
  result: t.result,
  created: t.created,
  updated: t.updated,
  delivered: t.delivered ?? null,
  minutes: t.minutes ?? null,
  content,
  machine,
  updated_at: at,
});

const ticketTime = (s: string) => parseWhen(s)?.getTime() ?? 0;

/** Three-way per uid: only one side changed → it wins; both → later `atualizado`, then machine. */
function decideTicket(local: string, l: Ticket, r: RemoteTicket, base: string | undefined, me: string): "push" | "pull" | "same" {
  if (local === r.content) return "same";
  if (base !== undefined) {
    const localChanged = hashOf(local) !== base;
    const remoteChanged = hashOf(r.content) !== base;
    if (localChanged && !remoteChanged) return "push";
    if (!localChanged && remoteChanged) return "pull";
  }
  const lt = ticketTime(l.updated);
  const rt = ticketTime(r.updated);
  if (lt !== rt) return lt > rt ? "push" : "pull";
  return me >= r.machine ? "push" : "pull";
}

// ---- the app's engine

let engine: SyncEngine | undefined;

export function defaultEngine(): SyncEngine {
  return (engine ??= new SyncEngine({
    roots: { agents: globalAgentsDir, flows: globalFlowsDir, tickets: ticketsDir() },
    stateFile: defaultStateFile,
    usageFile,
    store: () => pgStore(readFileSync(neonUrlFile, "utf8").trim()),
    secrets: { dir: configDir, passphrase: () => readFileSync(neonUrlFile, "utf8").trim() },
  }));
}

export const syncConfigured = () => existsSync(neonUrlFile);
export const machineName = () => defaultEngine().machineName();

/** Saves one ticket to the database right away; the local note was already written. Best effort. */
export async function pushTicketNow(t: Ticket): Promise<void> {
  if (!syncConfigured()) return;
  const content = readFileSync(t.path, "utf8");
  const store = pgStore(readFileSync(neonUrlFile, "utf8").trim());
  try {
    await store.ensure();
    await store.putTicket(remoteTicket(t, machineName(), new Date(), content));
  } finally {
    await store.close();
  }
}

/** A ticket note edited by hand (built-in editor or Obsidian): push what it now says. */
export async function pushTicketFile(path: string): Promise<void> {
  const t = parseTicket(readFileSync(path, "utf8"), path);
  if (t) await pushTicketNow(t);
}
