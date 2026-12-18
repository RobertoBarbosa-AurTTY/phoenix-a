/**
 * The move from the Portuguese data layout. The fixtures are legacy data on purpose: they are
 * what older versions wrote, and the point is that it comes out in the English layout with sync
 * seeing nothing to move.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SEEDS } from "./agents.js";
import { SEED as FLOW_SEED } from "./flows.js";
import { migrateFlowText, migrateLocal, migrateRemote, migrateTicketText } from "./migrate.js";
import { SYNCED_SETTINGS, SyncEngine } from "./sync.js";
import { memoryStore } from "./syncStore.js";
import { listTickets } from "./tickets.js";

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const LEGACY_FOCUS = readFileSync(join(import.meta.dir, "fixtures", "legacy-focus-seed.md"), "utf8");
const LEGACY_DELIVERY = readFileSync(join(import.meta.dir, "fixtures", "legacy-delivery-flow.md"), "utf8");

const LEGACY_FLOW = "---\nname: Delivery\nquando: ticket-finalizado\n# a comment\nmaquinas: home, work\n---\n- $ git push\n";
const LEGACY_TICKET =
  "---\nid: 3\nuid: u-3\nstatus: finalizado\nprojeto: api\ncriado: 2026-12-13T08:00\natualizado: 2026-12-13T09:00\nentregue: 2026-12-13T09:00\nduracao_min: 60\ntags: [ticket]\n---\n# Fix login\n\n**Escopo:** login fails\n\n**Solução:** fixed the token check\n";

/** Synced settings this test leaves unset (null on both sides). */
const OTHER_SETTINGS = SYNCED_SETTINGS.filter((k) => k !== "defaultModel" && k !== "agent");

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("text transforms", () => {
  test("flow frontmatter keys and trigger values; body and comments untouched", () => {
    const out = migrateFlowText(LEGACY_FLOW);
    expect(out).toBe("---\nname: Delivery\nwhen: ticket-done\n# a comment\nmachines: home, work\n---\n- $ git push\n");
    expect(migrateFlowText(out)).toBe(out);
  });

  test("ticket note becomes the English format and parses", () => {
    const out = migrateTicketText(LEGACY_TICKET);
    expect(out).toContain("status: done\nproject: api\ncreated: 2026-12-13T08:00\nupdated: 2026-12-13T09:00\ndelivered: 2026-12-13T09:00\nduration_min: 60");
    expect(out).toContain("**Scope:** login fails");
    expect(out).toContain("**Solution:** fixed the token check");
    expect(migrateTicketText(out)).toBe(out);
    expect(migrateTicketText(LEGACY_TICKET.replace("finalizado", "cancelado").replace("Solução", "Motivo"))).toContain("**Reason:**");
  });
});

/** One machine that synced with the legacy layout: same files on disk, in sync.json and in the store. */
function legacySetup() {
  const dir = mkdtempSync(join(tmpdir(), "phx-migrate-"));
  temps.push(dir);
  const env = { configDir: join(dir, "config"), stateDir: join(dir, "state"), ticketsDir: join(dir, "tickets"), home: join(dir, "home") };
  const files: Record<string, string> = {
    "agentes/foco.md": LEGACY_FOCUS,
    "agentes/mine.md": "---\nname: Mine\n---\nmy own prompt\n",
    "orquestracao/entrega.md": LEGACY_FLOW,
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(env.configDir, path, ".."), { recursive: true });
    writeFileSync(join(env.configDir, path), content);
  }
  mkdirSync(env.ticketsDir, { recursive: true });
  writeFileSync(join(env.ticketsDir, "T-0003 Fix login.md"), LEGACY_TICKET);
  mkdirSync(env.stateDir, { recursive: true });
  writeFileSync(join(env.stateDir, "trabalho.json"), '["/work/api"]\n');
  writeFileSync(join(env.configDir, "config.json"), JSON.stringify({ model: "orquestrador", tabModels: { "/x": "orquestrador-opus" }, agent: "foco" }));
  const at = new Date("2026-12-13T10:00:00Z");
  writeFileSync(
    join(env.stateDir, "sync.json"),
    JSON.stringify({
      machine: "home",
      files: { ...Object.fromEntries(Object.entries(files).map(([p, c]) => [p, hashOf(c)])), "agentes/gone.md": null },
      tickets: { "u-3": hashOf(LEGACY_TICKET) },
      settings: {
        defaultModel: { synced: '"orquestrador"', local: '"orquestrador"', localAt: at.toISOString() },
        agent: { synced: '"foco"', local: '"foco"', localAt: at.toISOString() },
        ...Object.fromEntries(OTHER_SETTINGS.map((k) => [k, { synced: "null", local: "null", localAt: at.toISOString() }])),
      },
    }),
  );

  const store = memoryStore();
  for (const [path, content] of Object.entries(files))
    store.files.set(path, { path, content, hash: hashOf(content), updated_at: at, deleted: false, machine: "home" });
  store.files.set("agentes/gone.md", { path: "agentes/gone.md", content: null, hash: null, updated_at: at, deleted: true, machine: "home" });
  store.tickets.set("u-3", {
    uid: "u-3", id: 3, project: "api", title: "Fix login", status: "finalizado", scope: "login fails", result: "fixed the token check",
    created: "2026-12-13T08:00", updated: "2026-12-13T09:00", delivered: "2026-12-13T09:00", minutes: 60, content: LEGACY_TICKET, machine: "home", updated_at: at,
  });
  store.settings.set("defaultModel", { key: "defaultModel", value: '"orquestrador"', updated_at: at, machine: "home" });
  store.settings.set("agent", { key: "agent", value: '"foco"', updated_at: at, machine: "home" });
  for (const key of OTHER_SETTINGS) store.settings.set(key, { key, value: "null", updated_at: at, machine: "home" });
  store.usage.set("1", { id: "1", at: at.toISOString(), machine: "home", project: "api", model: "orquestrador", provider: "claude", tokens_in: 1, tokens_out: 1, cache_read: 0, cost_usd: null, duration_ms: 1, ok: true });

  const engine = new SyncEngine({
    roots: { agents: join(env.configDir, "agents"), flows: join(env.configDir, "flows"), tickets: env.ticketsDir },
    stateFile: join(env.stateDir, "sync.json"),
    usageFile: join(env.stateDir, "usage.jsonl"),
    freeFile: join(env.stateDir, "free-quota.json"),
    store: () => store,
    now: () => new Date("2026-12-17T10:00:00Z"),
    remove: (f) => unlinkSync(f),
  });
  return { env, store, engine };
}

describe("migrateLocal + migrateRemote", () => {
  test("local files, config and state move to the English layout", () => {
    const { env } = legacySetup();
    migrateLocal(env);
    expect(existsSync(join(env.configDir, "agentes"))).toBe(false);
    expect(readFileSync(join(env.configDir, "agents", "focus.md"), "utf8")).toBe(SEEDS.focus!);
    expect(existsSync(join(env.configDir, "agents", "foco.md"))).toBe(false);
    expect(readFileSync(join(env.configDir, "agents", "mine.md"), "utf8")).toContain("my own prompt");
    expect(readFileSync(join(env.configDir, "flows", "entrega.md"), "utf8")).toContain("when: ticket-done");
    expect(listTickets(undefined, env.ticketsDir)[0]).toMatchObject({ status: "done", project: "api", minutes: 60, result: "fixed the token check" });
    expect(readFileSync(join(env.stateDir, "work.json"), "utf8")).toContain("/work/api");
    expect(JSON.parse(readFileSync(join(env.configDir, "config.json"), "utf8"))).toEqual({
      model: "orchestrator", tabModels: { "/x": "orchestrator-opus" }, agent: "focus",
    });
  });

  test("after both sides migrate, sync has nothing to move", async () => {
    const { env, store, engine } = legacySetup();
    migrateLocal(env);
    const r = await engine.sync({ defaultModel: "orchestrator", agent: "focus" });
    expect(r).toMatchObject({ pushed: 0, pulled: { agents: 0, flows: 0, tickets: 0 }, conflicts: [], settings: {} });

    expect([...store.files.keys()].sort()).toEqual(["agents/focus.md", "agents/gone.md", "agents/mine.md", "flows/entrega.md"]);
    expect(store.files.get("agents/focus.md")!.content).toBe(SEEDS.focus!);
    expect(store.files.get("flows/entrega.md")!.content).toContain("when: ticket-done");
    expect(store.tickets.get("u-3")).toMatchObject({ status: "done" });
    expect(store.tickets.get("u-3")!.content).toContain("**Solution:**");
    expect(store.settings.get("agent")!.value).toBe('"focus"');
    expect(store.settings.get("defaultModel")!.value).toBe('"orchestrator"');
    expect(store.usage.get("1")!.model).toBe("orchestrator");
    // Nothing changed on disk either.
    expect(readFileSync(join(env.configDir, "agents", "focus.md"), "utf8")).toBe(SEEDS.focus!);
    expect(existsSync(join(env.configDir, "agents", "foco.md"))).toBe(false);
  });

  test("migrateRemote runs once", async () => {
    const { store } = legacySetup();
    expect(await migrateRemote(store, "home", new Date())).toBe(true);
    expect(await migrateRemote(store, "home", new Date())).toBe(false);
  });

  test("the untouched example flow becomes the English one", () => {
    const { env } = legacySetup();
    writeFileSync(join(env.configDir, "orquestracao", "entrega.md"), LEGACY_DELIVERY);
    migrateLocal(env);
    expect(readFileSync(join(env.configDir, "flows", "delivery.md"), "utf8")).toBe(FLOW_SEED);
    expect(existsSync(join(env.configDir, "flows", "entrega.md"))).toBe(false);
  });

  test("an edited starter agent keeps its name and text", () => {
    const { env } = legacySetup();
    writeFileSync(join(env.configDir, "agentes", "foco.md"), LEGACY_FOCUS + "\n- my extra rule\n");
    migrateLocal(env);
    expect(readFileSync(join(env.configDir, "agents", "foco.md"), "utf8")).toContain("my extra rule");
    expect(existsSync(join(env.configDir, "agents", "focus.md"))).toBe(false);
    expect(JSON.parse(readFileSync(join(env.configDir, "config.json"), "utf8")).agent).toBe("foco");
  });
});
