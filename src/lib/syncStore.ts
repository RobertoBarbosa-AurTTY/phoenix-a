/**
 * Where sync keeps the shared copy. `pgStore` is the real one (Neon Postgres);
 * `memoryStore` behaves the same in memory, for tests.
 */
import { SQL } from "bun";

export interface RemoteSetting {
  key: string;
  /** The setting as JSON text. */
  value: string;
  updated_at: Date;
  machine: string;
}

export interface RemoteFile {
  path: string;
  content: string | null;
  /** null when deleted (tombstone). */
  hash: string | null;
  updated_at: Date;
  deleted: boolean;
  machine: string;
}

/** One answer: who answered, how much it used, how long it took. */
export interface UsageRow {
  /** Random id made where the answer happened: uploading twice is harmless. */
  id: string;
  at: string;
  machine: string;
  project: string;
  model: string;
  provider: string;
  tokens_in: number;
  tokens_out: number;
  cache_read: number;
  /** null when the backend bills by plan (Claude) and gives no price. */
  cost_usd: number | null;
  duration_ms: number;
  ok: boolean;
}

/** A demand ticket row in the tickets table; uid is the stable key, id is only what the user sees. */
export interface RemoteTicket {
  uid: string;
  id: number;
  project: string;
  title: string;
  status: string;
  scope: string;
  result: string;
  created: string;
  updated: string;
  delivered: string | null;
  minutes: number | null;
  /** The note as written, so pulling keeps any prose the fields above do not capture. */
  content: string;
  machine: string;
  updated_at: Date;
}

/** One model request counted against the free daily cap: per UTC day and machine. */
export interface RemoteFreeUsage {
  day: string;
  machine: string;
  used: number;
  updated_at: Date;
}

/** An API key file (deepseek.key, …), encrypted on this side: the database never sees it in clear. */
export interface RemoteSecret {
  name: string;
  /** base64 iv.tag.data, AES-256-GCM. */
  cipher: string;
  /** HMAC of the clear text: tells who changed what without decrypting. */
  hash: string;
  updated_at: Date;
  machine: string;
}

export interface SyncStore {
  ensure(): Promise<void>;
  getSettings(): Promise<RemoteSetting[]>;
  putSetting(s: RemoteSetting): Promise<void>;
  getFiles(): Promise<RemoteFile[]>;
  /** Writes only if the row still has hash `expected` (undefined/null = no row or a tombstone). */
  putFile(f: RemoteFile, expected: string | null | undefined): Promise<boolean>;
  /** Removes the row outright (used only by the layout migration, lib/migrate.ts). */
  deleteFile(path: string): Promise<void>;
  /** Renames model ids in the usage table (layout migration). */
  renameUsageModels(map: Record<string, string>): Promise<void>;
  getTickets(): Promise<RemoteTicket[]>;
  putTicket(t: RemoteTicket): Promise<void>;
  getSecrets(): Promise<RemoteSecret[]>;
  putSecret(s: RemoteSecret): Promise<void>;
  touchMachine(name: string): Promise<void>;
  putUsage(rows: UsageRow[]): Promise<void>;
  getUsage(since: Date): Promise<UsageRow[]>;
  getFreeUsage(day: string): Promise<RemoteFreeUsage[]>;
  /** Raises the count for (day, machine); never lowers it, so a stale machine cannot undo another's. */
  addFreeUsage(day: string, machine: string, used: number): Promise<void>;
  close(): Promise<void>;
}

export function pgStore(url: string): SyncStore {
  // One short-lived connection: Neon suspends the database when nobody is connected.
  // prepare: false — the "-pooler" endpoint is PgBouncer, which shares prepared statements
  // between clients ("cached plan must not change result type" after a schema change).
  const sql = new SQL({ url, max: 1, idleTimeout: 20, connectionTimeout: 15, prepare: false });
  let ready = false;
  return {
    async ensure() {
      if (ready) return;
      await sql`create table if not exists settings (
        key text primary key, value text not null, updated_at timestamptz not null, machine text not null)`;
      await sql`create table if not exists files (
        path text primary key, content text, hash text, updated_at timestamptz not null,
        deleted boolean not null default false, machine text not null)`;
      await sql`create table if not exists machines (name text primary key, last_sync timestamptz)`;
      await sql`create table if not exists tickets (
        uid text primary key, id integer not null, project text not null, title text not null,
        status text not null, scope text not null, result text not null, created text not null,
        updated text not null, delivered text, minutes integer, content text not null,
        machine text not null, updated_at timestamptz not null)`;
      await sql`create table if not exists usage (
        id text primary key, at timestamptz not null, machine text not null, project text not null,
        model text not null, provider text not null, tokens_in integer not null, tokens_out integer not null,
        cache_read integer not null, cost_usd double precision, duration_ms integer not null, ok boolean not null)`;
      await sql`create index if not exists usage_at on usage (at)`;
      await sql`create table if not exists free_usage (
        day text not null, machine text not null, used integer not null, updated_at timestamptz not null,
        primary key (day, machine))`;
      await sql`create table if not exists secrets (
        name text primary key, cipher text not null, hash text not null, updated_at timestamptz not null, machine text not null)`;
      ready = true;
    },
    async getSettings() {
      return (await sql`select key, value, updated_at, machine from settings`) as RemoteSetting[];
    },
    async putSetting(s) {
      await sql`insert into settings (key, value, updated_at, machine) values (${s.key}, ${s.value}, ${s.updated_at}, ${s.machine})
        on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at, machine = excluded.machine`;
    },
    async getFiles() {
      return (await sql`select path, content, hash, updated_at, deleted, machine from files`) as RemoteFile[];
    },
    async putFile(f, expected) {
      const rows = await sql`insert into files (path, content, hash, updated_at, deleted, machine)
        values (${f.path}, ${f.content}, ${f.hash}, ${f.updated_at}, ${f.deleted}, ${f.machine})
        on conflict (path) do update set content = excluded.content, hash = excluded.hash, updated_at = excluded.updated_at,
          deleted = excluded.deleted, machine = excluded.machine
        where files.hash is not distinct from ${expected ?? null}
        returning path`;
      return rows.length > 0;
    },
    async deleteFile(path) {
      await sql`delete from files where path = ${path}`;
    },
    async renameUsageModels(map) {
      for (const [from, to] of Object.entries(map)) await sql`update usage set model = ${to} where model = ${from}`;
    },
    async getTickets() {
      const rows = (await sql`select uid, id, project, title, status, scope, result, created, updated, delivered, minutes, content, machine, updated_at from tickets`) as RemoteTicket[];
      return rows.map((r) => ({ ...r, updated_at: new Date(r.updated_at) }));
    },
    async putTicket(t) {
      await sql`insert into tickets (uid, id, project, title, status, scope, result, created, updated, delivered, minutes, content, machine, updated_at)
        values (${t.uid}, ${t.id}, ${t.project}, ${t.title}, ${t.status}, ${t.scope}, ${t.result}, ${t.created}, ${t.updated}, ${t.delivered}, ${t.minutes}, ${t.content}, ${t.machine}, ${t.updated_at})
        on conflict (uid) do update set id = excluded.id, project = excluded.project, title = excluded.title, status = excluded.status,
          scope = excluded.scope, result = excluded.result, created = excluded.created, updated = excluded.updated,
          delivered = excluded.delivered, minutes = excluded.minutes, content = excluded.content,
          machine = excluded.machine, updated_at = excluded.updated_at`;
    },
    async getSecrets() {
      const rows = (await sql`select name, cipher, hash, updated_at, machine from secrets`) as RemoteSecret[];
      return rows.map((r) => ({ ...r, updated_at: new Date(r.updated_at) }));
    },
    async putSecret(x) {
      await sql`insert into secrets (name, cipher, hash, updated_at, machine) values (${x.name}, ${x.cipher}, ${x.hash}, ${x.updated_at}, ${x.machine})
        on conflict (name) do update set cipher = excluded.cipher, hash = excluded.hash, updated_at = excluded.updated_at, machine = excluded.machine`;
    },
    async touchMachine(name) {
      await sql`insert into machines (name, last_sync) values (${name}, now())
        on conflict (name) do update set last_sync = excluded.last_sync`;
    },
    async putUsage(rows) {
      for (const r of rows) {
        await sql`insert into usage ${sql(r)} on conflict (id) do nothing`;
      }
    },
    async getUsage(since) {
      const rows = await sql`select * from usage where at >= ${since} order by at`;
      return rows.map((r: UsageRow & { at: Date | string }) => ({ ...r, at: new Date(r.at).toISOString() }));
    },
    async getFreeUsage(day) {
      const rows = (await sql`select day, machine, used, updated_at from free_usage where day = ${day}`) as RemoteFreeUsage[];
      return rows.map((r) => ({ ...r, updated_at: new Date(r.updated_at) }));
    },
    async addFreeUsage(day, machine, used) {
      await sql`insert into free_usage (day, machine, used, updated_at) values (${day}, ${machine}, ${used}, now())
        on conflict (day, machine) do update set used = greatest(free_usage.used, excluded.used), updated_at = now()
        where free_usage.used < excluded.used`;
    },
    async close() {
      await sql.close().catch(() => {});
    },
  };
}

/** Same rules as pgStore, kept in memory (tests; two "machines" can share one). */
export function memoryStore(): SyncStore & {
  files: Map<string, RemoteFile>;
  settings: Map<string, RemoteSetting>;
  tickets: Map<string, RemoteTicket>;
  usage: Map<string, UsageRow>;
  free: Map<string, RemoteFreeUsage>;
  secrets: Map<string, RemoteSecret>;
} {
  const files = new Map<string, RemoteFile>();
  const settings = new Map<string, RemoteSetting>();
  const tickets = new Map<string, RemoteTicket>();
  const usage = new Map<string, UsageRow>();
  const free = new Map<string, RemoteFreeUsage>();
  const secrets = new Map<string, RemoteSecret>();
  return {
    files,
    settings,
    tickets,
    usage,
    free,
    secrets,
    async ensure() {},
    async getSettings() {
      return [...settings.values()].map((s) => ({ ...s }));
    },
    async putSetting(s) {
      settings.set(s.key, { ...s });
    },
    async getFiles() {
      return [...files.values()].map((f) => ({ ...f }));
    },
    async putFile(f, expected) {
      const cur = files.get(f.path);
      if (cur && cur.hash !== (expected ?? null)) return false;
      files.set(f.path, { ...f });
      return true;
    },
    async deleteFile(path) {
      files.delete(path);
    },
    async renameUsageModels(map) {
      for (const r of usage.values()) if (map[r.model]) r.model = map[r.model]!;
    },
    async getTickets() {
      return [...tickets.values()].map((t) => ({ ...t }));
    },
    async putTicket(t) {
      tickets.set(t.uid, { ...t });
    },
    async getSecrets() {
      return [...secrets.values()].map((x) => ({ ...x }));
    },
    async putSecret(x) {
      secrets.set(x.name, { ...x });
    },
    async touchMachine() {},
    async putUsage(rows) {
      for (const r of rows) if (!usage.has(r.id)) usage.set(r.id, { ...r });
    },
    async getUsage(since) {
      return [...usage.values()].filter((r) => new Date(r.at) >= since).sort((a, b) => a.at.localeCompare(b.at));
    },
    async getFreeUsage(day) {
      return [...free.values()].filter((r) => r.day === day).map((r) => ({ ...r }));
    },
    async addFreeUsage(day, machine, used) {
      const key = `${day}\u0000${machine}`;
      const cur = free.get(key);
      if (cur && cur.used >= used) return;
      free.set(key, { day, machine, used, updated_at: new Date() });
    },
    async close() {},
  };
}
