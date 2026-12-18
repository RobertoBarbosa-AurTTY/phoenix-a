/**
 * One-time move from the Portuguese data layout (Phoenix A before it went English-only) to the
 * English one. Every rename here is a pure, idempotent text transform, and the same transform is
 * applied to the local files, to the sync state (sync.json) and to the sync database, so after
 * migrating, sync sees both sides already agreeing and moves nothing.
 *
 * The Portuguese words below are the legacy names being read; nothing writes them any more.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SEEDS } from "./agents.js";
import { SEED as FLOW_SEED } from "./flows.js";
import type { SyncStore } from "./syncStore.js";

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

/** Bumped when a new migration step is added; stored locally and in the sync database. */
export const LAYOUT = "en-1";

// ---- legacy names

const LEGACY_ROOTS: Record<string, string> = { agentes: "agents", orquestracao: "flows" };
const LEGACY_TRIGGERS: Record<string, string> = {
  sempre: "always",
  "ticket-aberto": "ticket-opened",
  "ticket-finalizado": "ticket-done",
  "ticket-cancelado": "ticket-cancelled",
};
const LEGACY_STATUS: Record<string, string> = { pendente: "open", finalizado: "done", cancelado: "cancelled" };
const LEGACY_TICKET_KEYS: Record<string, string> = {
  projeto: "project",
  criado: "created",
  atualizado: "updated",
  entregue: "delivered",
  duracao_min: "duration_min",
};
const LEGACY_TICKET_LABELS: Record<string, string> = { Escopo: "Scope", "Solução": "Solution", Motivo: "Reason" };
export const LEGACY_MODELS: Record<string, string> = { orquestrador: "orchestrator", "orquestrador-opus": "orchestrator-opus" };

/**
 * The starter agents as Phoenix A wrote them in Portuguese (sha256 prefix of the file). A file
 * still byte-identical to one of these was never edited, so it is replaced by the English seed;
 * an edited one is the user's own text and keeps its name and content.
 */
const LEGACY_SEEDS: Record<string, { hash: string; id: string }> = {
  foco: { hash: "5f22a44e0a08d9c0c92333daf80229f2", id: "focus" },
  analitico: { hash: "f9997afee5c386b7996987344bf79e6d", id: "analytical" },
  tutor: { hash: "e132d2b57c0fe643eabf810adf6218f2", id: "tutor" },
};

/** The example flow as older versions wrote it (two wordings); untouched, it becomes the English one. */
const LEGACY_FLOW_SEEDS = new Set(["707a51c29d91c86b20eb79a7519c6081", "45ba9aad2ede601513c7ac1a9f933153"]);

// ---- pure transforms

/** Applies `fn` to each `key: value` line of the frontmatter, leaving the body alone. */
function mapFrontmatter(text: string, fn: (key: string, value: string) => [string, string] | undefined): string {
  const m = text.match(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$)[\s\S]*)$/);
  if (!m) return text;
  const lines = m[2]!.split(/\r?\n/).map((line) => {
    const kv = line.match(/^(\s*)([\w-]+)(\s*:\s*)(.*?)(\s*)$/);
    if (!kv) return line;
    const out = fn(kv[2]!, kv[4]!);
    return out ? `${kv[1]}${out[0]}${kv[3]}${out[1]}${kv[5]}` : line;
  });
  return m[1] + lines.join("\n") + m[3];
}

/** `quando:` → `when:` (with the trigger values), `maquinas:` → `machines:`. */
export function migrateFlowText(text: string): string {
  return mapFrontmatter(text, (k, v) => {
    if (k === "quando") return ["when", LEGACY_TRIGGERS[v] ?? v];
    if (k === "maquinas") return ["machines", v];
    return undefined;
  });
}

/** Frontmatter keys, the status value and the bold labels of the body. */
export function migrateTicketText(text: string): string {
  const out = mapFrontmatter(text, (k, v) => {
    if (k === "status") return ["status", LEGACY_STATUS[v] ?? v];
    if (LEGACY_TICKET_KEYS[k]) return [LEGACY_TICKET_KEYS[k]!, v];
    return undefined;
  });
  return out.replace(/^\*\*(Escopo|Solução|Motivo):\*\*/gm, (_, label: string) => `**${LEGACY_TICKET_LABELS[label]}:**`);
}

export const migrateStatus = (s: string) => LEGACY_STATUS[s] ?? s;
export const migrateModel = (m: string) => LEGACY_MODELS[m] ?? m;

/** A path inside the synced folders ("agentes/x.md") with its root renamed. */
export function migrateSyncPath(path: string): string {
  const i = path.indexOf("/");
  const root = i > 0 ? path.slice(0, i) : "";
  return LEGACY_ROOTS[root] ? `${LEGACY_ROOTS[root]}${path.slice(i)}` : path;
}

/**
 * One synced file: its new path and content. `path` is already under the new root name;
 * untouched starter agents become the English seed.
 */
export function migrateSyncedFile(path: string, content: string): { path: string; content: string } {
  const [root, name] = [path.slice(0, path.indexOf("/")), path.slice(path.indexOf("/") + 1)];
  if (root === "flows") {
    if (name === "entrega.md" && LEGACY_FLOW_SEEDS.has(hashOf(content))) return { path: "flows/delivery.md", content: FLOW_SEED };
    return { path, content: migrateFlowText(content) };
  }
  if (root === "agents") {
    const legacy = LEGACY_SEEDS[name.replace(/\.md$/, "")];
    if (legacy && hashOf(content) === legacy.hash) return { path: `agents/${legacy.id}.md`, content: SEEDS[legacy.id]! };
  }
  return { path, content };
}

/** The agent id a setting points at, after its starter file was renamed. */
export function migrateAgentId(id: string, renamed: Set<string>): string {
  return renamed.has(id) ? LEGACY_SEEDS[id]!.id : id;
}

// ---- local files

const stateDir = () => join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a");
const configDir = () => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "phoenix-a");

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/** Moves `from` to `to`; when both exist, the files of `from` that `to` lacks are moved in. */
function moveDir(from: string, to: string): void {
  if (!existsSync(from)) return;
  if (!existsSync(to)) {
    renameSync(from, to);
    return;
  }
  for (const name of readdirSync(from)) if (!existsSync(join(to, name))) renameSync(join(from, name), join(to, name));
  try {
    rmdirSync(from);
  } catch {
    // Not empty: a name existed on both sides; the new folder wins and the old one stays as is.
  }
}

function moveFile(from: string, to: string): void {
  if (existsSync(from) && !existsSync(to)) renameSync(from, to);
}

/** Rewrites a file through `fn` when it changes it; returns [old, new] text when it did. */
function rewrite(file: string, fn: (text: string) => string): [string, string] | undefined {
  const old = read(file);
  if (old === undefined) return undefined;
  const next = fn(old);
  if (next === old) return undefined;
  writeFileSync(file, next);
  return [old, next];
}

const mdFiles = (dir: string) => {
  try {
    return readdirSync(dir).filter((f) => f.endsWith(".md") && statSync(join(dir, f)).isFile());
  } catch {
    return [];
  }
};

/** A project's own .phoenix-a/agentes and orquestracao folders (not synced). */
export function migrateProject(cwd: string): void {
  const base = join(cwd, ".phoenix-a");
  if (!existsSync(join(base, "agentes")) && !existsSync(join(base, "orquestracao"))) return;
  try {
    moveDir(join(base, "agentes"), join(base, "agents"));
    moveDir(join(base, "orquestracao"), join(base, "flows"));
    for (const f of mdFiles(join(base, "flows"))) rewrite(join(base, "flows", f), migrateFlowText);
  } catch {
    // A read-only project keeps its old folders; they are just not read.
  }
}

export interface LocalMigrationEnv {
  configDir: string;
  stateDir: string;
  ticketsDir: string;
  /** Where ~/.cache and ~/.config of the MCP servers live (tests use a temp folder). */
  home: string;
}

/** Renames the keys of one JSON object (and maps some values), keeping key order. */
function renameKeys(obj: Record<string, unknown>, keys: Record<string, string>, values: Record<string, Record<string, string>> = {}) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = keys[k] ?? k;
    out[key] = typeof v === "string" && values[key]?.[v] ? values[key]![v] : v;
  }
  return out;
}

/** A JSON Lines file moved to `to` with every record's keys renamed; bad lines are kept as they are. */
function migrateJsonl(from: string, to: string, keys: Record<string, string>, values: Record<string, Record<string, string>> = {}): void {
  const text = read(from);
  if (text === undefined || existsSync(to)) return;
  const lines = text.split("\n").map((line) => {
    if (!line.trim()) return line;
    try {
      return JSON.stringify(renameKeys(JSON.parse(line), keys, values));
    } catch {
      return line;
    }
  });
  writeFileSync(to, lines.join("\n"));
  unlinkSync(from);
}

/** The DeepSeek and triage MCP servers' caches and config (see mcp/deepseek.ts, mcp/triage.ts). */
function migrateMcpData(home: string): void {
  const ds = join(home, ".cache", "deepseek");
  migrateJsonl(join(ds, "uso.jsonl"), join(ds, "usage.jsonl"), { em: "at", chave: "key", modelo: "model", custo: "cost", pedido: "request" }, { key: { pago: "paid" } });
  migrateJsonl(
    join(ds, "delegacoes.jsonl"),
    join(ds, "delegations.jsonl"),
    { em: "at", evento: "event", nivel: "level", projeto: "project", teste: "test", turnos: "turns", custo: "cost", arquivos: "files" },
    { event: { criada: "created", vazia: "empty", falhou: "failed", aplicada: "applied", descartada: "discarded" } },
  );
  // Cached answers: their key hashes the old (Portuguese) prompt, so none can hit again.
  rmSync(join(ds, "respostas"), { recursive: true, force: true });
  // Pending patches keep working; their metadata gets the new keys.
  const roots = new Set<string>();
  for (const f of (() => { try { return readdirSync(join(ds, "patches")); } catch { return []; } })()) {
    if (!f.endsWith(".json")) continue;
    rewrite(join(ds, "patches", f), (text) => {
      try {
        const meta = renameKeys(JSON.parse(text), { raiz: "root", criado: "created" });
        if (typeof meta.root === "string") roots.add(meta.root);
        return JSON.stringify(meta);
      } catch {
        return text;
      }
    });
  }
  // Temporary worktrees of finished delegations: drop them and let git forget them.
  if (existsSync(join(ds, "trabalho"))) {
    rmSync(join(ds, "trabalho"), { recursive: true, force: true });
    for (const root of roots) spawnSync("git", ["-C", root, "worktree", "prune"], { stdio: "ignore", timeout: 5000 });
  }

  const tc = join(home, ".cache", "triagem");
  const tcNew = join(home, ".cache", "triage");
  if (existsSync(tc)) {
    mkdirSync(tcNew, { recursive: true });
    migrateJsonl(join(tc, "uso.jsonl"), join(tcNew, "usage.jsonl"), { em: "at", lidos: "read", devolvidos: "returned" });
    const index = read(join(tc, "indice.json"));
    if (index !== undefined && !existsSync(join(tcNew, "index.json"))) {
      try {
        const v = JSON.parse(index);
        const next = Array.isArray(v) ? v.map((e) => renameKeys(e, { vetor: "vector" })) : Object.fromEntries(Object.entries(v).map(([k, e]) => [k, renameKeys(e as Record<string, unknown>, { vetor: "vector" })]));
        writeFileSync(join(tcNew, "index.json"), JSON.stringify(next));
      } catch {
        // Unreadable index: triage rebuilds it.
      }
    }
    rmSync(tc, { recursive: true, force: true });
  }
  const cfg = join(home, ".config", "triagem");
  const cfgNew = join(home, ".config", "triage");
  if (existsSync(cfg)) {
    moveDir(cfg, cfgNew);
    moveFile(join(cfgNew, "mascarar.txt"), join(cfgNew, "mask.txt"));
    rewrite(join(cfgNew, "env"), (text) =>
      text
        .replace(/\bTRIAGEM_NOTAS\b/g, "TRIAGE_NOTES")
        .replace(/\bTRIAGEM_LOCAL_MODELO\b/g, "TRIAGE_LOCAL_MODEL")
        .replace(/\bTRIAGEM_MODELO\b/g, "TRIAGE_MODEL")
        .replace(/\bTRIAGEM_/g, "TRIAGE_")
        .replace(/\bDEEPSEEK_MCP_MODELO\b/g, "DEEPSEEK_MCP_MODEL")
        .replace(/\bDEEPSEEK_MCP_PRO_LIVRE\b/g, "DEEPSEEK_MCP_PRO_FREE"),
    );
  }
}

/**
 * Renames the global folders, starter agents, flow and ticket frontmatter, the per-machine state
 * files and the values in config.json, and keeps sync.json in step. Cheap after the first run.
 */
export function migrateLocal(env: LocalMigrationEnv): void {
  const marker = join(env.stateDir, "layout");
  if (read(marker)?.trim() === LAYOUT) return;

  migrateMcpData(env.home);

  // Per-machine state files.
  moveFile(join(env.stateDir, "trabalho.json"), join(env.stateDir, "work.json"));
  moveFile(join(env.stateDir, "testes.json"), join(env.stateDir, "tests.json"));

  // Synced folders. `changed` maps an old synced path to its new path and hashes.
  const changed = new Map<string, { path: string; oldHash: string; hash: string }>();
  const renamedAgents = new Set<string>();
  for (const [old, root] of Object.entries(LEGACY_ROOTS)) {
    const dir = join(env.configDir, root);
    const before = new Map(mdFiles(join(env.configDir, old)).map((f) => [f, read(join(env.configDir, old, f)) ?? ""]));
    moveDir(join(env.configDir, old), dir);
    for (const f of mdFiles(dir)) {
      const file = join(dir, f);
      const text = read(file) ?? "";
      const next = migrateSyncedFile(`${root}/${f}`, text);
      if (next.path !== `${root}/${f}`) {
        // An untouched starter file: the English one replaces it (unless that name is taken).
        const target = join(env.configDir, next.path);
        if (existsSync(target)) continue;
        writeFileSync(target, next.content);
        unlinkSync(file);
        if (root === "agents") renamedAgents.add(f.replace(/\.md$/, ""));
      } else if (next.content !== text) {
        writeFileSync(file, next.content);
      }
      if (before.has(f) || next.content !== text || next.path !== `${root}/${f}`) {
        changed.set(`${old}/${f}`, { path: next.path, oldHash: hashOf(before.get(f) ?? text), hash: hashOf(next.content) });
      }
    }
  }

  // Ticket notes (usually in the Obsidian vault).
  const tickets = new Map<string, string>();
  for (const f of mdFiles(env.ticketsDir)) {
    const done = rewrite(join(env.ticketsDir, f), migrateTicketText);
    if (done) tickets.set(hashOf(done[0]), hashOf(done[1]));
  }

  // config.json: model ids and the chosen agent.
  rewrite(join(env.configDir, "config.json"), (text) => {
    let cfg: Record<string, any>;
    try {
      cfg = JSON.parse(text);
    } catch {
      return text;
    }
    if (typeof cfg.model === "string") cfg.model = migrateModel(cfg.model);
    if (typeof cfg.defaultModel === "string") cfg.defaultModel = migrateModel(cfg.defaultModel);
    if (cfg.tabModels && typeof cfg.tabModels === "object")
      for (const k of Object.keys(cfg.tabModels)) cfg.tabModels[k] = migrateModel(String(cfg.tabModels[k]));
    if (typeof cfg.agent === "string") cfg.agent = migrateAgentId(cfg.agent, renamedAgents);
    const next = JSON.stringify(cfg, null, 2);
    return JSON.stringify(JSON.parse(text), null, 2) === next ? text : next;
  });

  // usage.jsonl: the model of each answer (same line count, so the upload offset still holds).
  rewrite(join(env.stateDir, "usage.jsonl"), (text) =>
    text.replace(/"model":"(orquestrador(?:-opus)?)"/g, (_, m: string) => `"model":"${migrateModel(m)}"`),
  );

  // sync.json: same renames, so the next sync finds nothing to move.
  rewrite(join(env.stateDir, "sync.json"), (text) => {
    let s: Record<string, any>;
    try {
      s = JSON.parse(text);
    } catch {
      return text;
    }
    const files: Record<string, string | null> = {};
    for (const [path, hash] of Object.entries((s.files ?? {}) as Record<string, string | null>)) {
      const c = changed.get(path);
      if (c && hash === c.oldHash) {
        files[c.path] = c.hash;
        // A starter agent renamed on both sides: the old name is known deleted.
        if (c.path !== migrateSyncPath(path)) files[migrateSyncPath(path)] = null;
      } else {
        files[migrateSyncPath(path)] = hash;
      }
    }
    s.files = files;
    for (const [uid, hash] of Object.entries((s.tickets ?? {}) as Record<string, string>)) {
      if (tickets.has(hash)) s.tickets[uid] = tickets.get(hash);
    }
    const values = (st: any, fn: (v: string) => string) => {
      for (const k of ["synced", "local"]) {
        if (typeof st?.[k] !== "string") continue;
        const v = JSON.parse(st[k]);
        if (typeof v === "string") st[k] = JSON.stringify(fn(v));
      }
    };
    values(s.settings?.defaultModel, migrateModel);
    values(s.settings?.agent, (v) => migrateAgentId(v, renamedAgents));
    return JSON.stringify(s, null, 2);
  });

  mkdirSync(env.stateDir, { recursive: true });
  writeFileSync(marker, LAYOUT + "\n");
}

export const defaultLocalEnv = (ticketsDir: string): LocalMigrationEnv => ({ configDir: configDir(), stateDir: stateDir(), ticketsDir, home: homedir() });

// ---- sync database

const LAYOUT_KEY = "_layout";

/**
 * The same renames in the shared database, once (guarded by a `_layout` row in settings,
 * which sync never reads as a setting). Safe to run twice: every transform is idempotent.
 */
export async function migrateRemote(db: SyncStore, machine: string, now: Date): Promise<boolean> {
  const settings = await db.getSettings();
  if (settings.find((s) => s.key === LAYOUT_KEY)?.value === JSON.stringify(LAYOUT)) return false;

  const files = await db.getFiles();
  const byPath = new Map(files.map((f) => [f.path, f]));
  const renamedAgents = new Set<string>();
  for (const f of files) {
    const moved = migrateSyncPath(f.path);
    if (moved === f.path && !f.path.startsWith("flows/") && !f.path.startsWith("agents/")) continue;
    const next = f.deleted || f.content === null ? { path: moved, content: null } : migrateSyncedFile(moved, f.content);
    if (next.path !== moved && moved.startsWith("agents/")) renamedAgents.add(moved.slice("agents/".length).replace(/\.md$/, ""));
    if (next.path === f.path && next.content === f.content) continue;
    const target = byPath.get(next.path);
    if (next.path !== f.path && target && !target.deleted) {
      // The new name already exists there: drop the old row only.
    } else {
      await db.putFile(
        { path: next.path, content: next.content, hash: next.content === null ? null : hashOf(next.content), deleted: next.content === null, updated_at: f.updated_at, machine: f.machine },
        target ? target.hash : undefined,
      );
    }
    if (next.path !== f.path) await db.deleteFile(f.path);
  }

  for (const t of await db.getTickets()) {
    const content = migrateTicketText(t.content);
    const status = migrateStatus(t.status);
    if (content !== t.content || status !== t.status) await db.putTicket({ ...t, content, status });
  }

  for (const s of settings) {
    if (s.key !== "defaultModel" && s.key !== "agent") continue;
    const v = JSON.parse(s.value);
    if (typeof v !== "string") continue;
    const next = s.key === "agent" ? migrateAgentId(v, renamedAgents) : migrateModel(v);
    if (next !== v) await db.putSetting({ ...s, value: JSON.stringify(next) });
  }

  await db.renameUsageModels(LEGACY_MODELS);
  await db.putSetting({ key: LAYOUT_KEY, value: JSON.stringify(LAYOUT), updated_at: now, machine });
  return true;
}
