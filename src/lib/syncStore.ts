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
  /** null when the backend bills by plan (Claude, Grok, Copilot) and gives no price. */
  cost_usd: number | null;
  duration_ms: number;
  ok: boolean;
}

export interface SyncStore {
  ensure(): Promise<void>;
  getSettings(): Promise<RemoteSetting[]>;
  putSetting(s: RemoteSetting): Promise<void>;
  getFiles(): Promise<RemoteFile[]>;
  /** Writes only if the row still has hash `expected` (undefined/null = no row or a tombstone). */
  putFile(f: RemoteFile, expected: string | null | undefined): Promise<boolean>;
  touchMachine(name: string): Promise<void>;
  putUsage(rows: UsageRow[]): Promise<void>;
  getUsage(since: Date): Promise<UsageRow[]>;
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
      await sql`create table if not exists usage (
        id text primary key, at timestamptz not null, machine text not null, project text not null,
        model text not null, provider text not null, tokens_in integer not null, tokens_out integer not null,
        cache_read integer not null, cost_usd double precision, duration_ms integer not null, ok boolean not null)`;
      await sql`create index if not exists usage_at on usage (at)`;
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
    async close() {
      await sql.close().catch(() => {});
    },
  };
}

/** Same rules as pgStore, kept in memory (tests; two "machines" can share one). */
export function memoryStore(): SyncStore & { files: Map<string, RemoteFile>; settings: Map<string, RemoteSetting>; usage: Map<string, UsageRow> } {
  const files = new Map<string, RemoteFile>();
  const settings = new Map<string, RemoteSetting>();
  const usage = new Map<string, UsageRow>();
  return {
    files,
    settings,
    usage,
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
    async touchMachine() {},
    async putUsage(rows) {
      for (const r of rows) if (!usage.has(r.id)) usage.set(r.id, { ...r });
    },
    async getUsage(since) {
      return [...usage.values()].filter((r) => new Date(r.at) >= since).sort((a, b) => a.at.localeCompare(b.at));
    },
    async close() {},
  };
}
