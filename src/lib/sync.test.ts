/**
 * Sync between two simulated computers sharing one in-memory store.
 * Each "machine" has its own temp folders and state file; nothing touches
 * the network, the real config or the desktop trash.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SyncEngine, type SyncedSettings } from "./sync.js";
import { memoryStore } from "./syncStore.js";
import { noteFreeRequest } from "./freeQuota.js";
import { listTickets, openTicket, updateTicket } from "./tickets.js";
import { recordUsage } from "./usage.js";

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake clock shared by both machines, so "newer" is under the test's control. */
function clock(start = Date.parse("2026-12-13T10:00:00Z")) {
  let t = start;
  return { now: () => new Date(t), tick: (ms = 60_000) => (t += ms), get t() { return t; } };
}

function machine(name: string, store: ReturnType<typeof memoryStore>, time: ReturnType<typeof clock>, neonUrl = "postgres://teste") {
  const dir = mkdtempSync(join(tmpdir(), `phx-sync-${name}-`));
  temps.push(dir);
  const roots = { agentes: join(dir, "agentes"), orquestracao: join(dir, "orquestracao"), tickets: join(dir, "tickets") };
  for (const d of Object.values(roots)) mkdirSync(d, { recursive: true });
  const usageFile = join(dir, "usage.jsonl");
  const freeFile = join(dir, "free-quota.json");
  const engine = new SyncEngine({
    roots,
    stateFile: join(dir, "sync.json"),
    usageFile,
    freeFile,
    store: () => store,
    now: time.now,
    remove: (f) => unlinkSync(f),
    secrets: { dir: join(dir, "config"), passphrase: () => neonUrl },
  });
  engine.setMachineName(name);
  let settings: SyncedSettings = {};
  return {
    engine,
    roots,
    usageFile,
    freeFile,
    /** Writes a file with mtime = the shared clock (so conflicts are deterministic). */
    write(root: keyof typeof roots, name: string, content: string) {
      const f = join(roots[root], name);
      writeFileSync(f, content);
      const when = time.now();
      utimesSync(f, when, when);
    },
    read: (root: keyof typeof roots, name: string) => readFileSync(join(roots[root], name), "utf8"),
    has: (root: keyof typeof roots, name: string) => existsSync(join(roots[root], name)),
    list: (root: keyof typeof roots) => readdirSync(roots[root]).sort(),
    remove: (root: keyof typeof roots, name: string) => unlinkSync(join(roots[root], name)),
    /** Changes settings the way the app does (note first, then sync). */
    set(values: SyncedSettings) {
      settings = { ...settings, ...values };
      engine.noteLocalSettings(settings);
    },
    get settings() {
      return settings;
    },
    async sync() {
      const r = await engine.sync(settings);
      settings = { ...settings, ...r.settings };
      return r;
    },
  };
}

function setup() {
  const store = memoryStore();
  const time = clock();
  return { store, time, a: machine("pessoal", store, time), b: machine("trabalho", store, time) };
}

const ticket = (id: number, title: string) =>
  `---\nid: ${id}\nstatus: pendente\nprojeto: x\ncriado: 2026-12-13T08:00\natualizado: 2026-12-13T08:00\n---\n# ${title}\n\n**Escopo:** ${title}\n`;

describe("settings", () => {
  test("a new machine adopts what is already in the database", async () => {
    const { a, b } = setup();
    a.set({ theme: "onyx", effort: "low" });
    await a.sync();
    b.set({ theme: "dracula", effort: "high" });
    const r = await b.sync();
    expect(r.settings).toEqual({ theme: "onyx", effort: "low" });
  });

  test("different keys changed on two machines both survive", async () => {
    const { a, b, time } = setup();
    a.set({ theme: "onyx", effort: "low" });
    await a.sync();
    b.set({ theme: "onyx", effort: "low" });
    await b.sync();
    time.tick();
    a.set({ theme: "dracula" });
    time.tick();
    b.set({ effort: "high" });
    await a.sync();
    await b.sync();
    await a.sync();
    expect(a.settings).toMatchObject({ theme: "dracula", effort: "high" });
    expect(b.settings).toMatchObject({ theme: "dracula", effort: "high" });
  });

  test("the same key changed on both: the later change wins", async () => {
    const { a, b, time } = setup();
    a.set({ theme: "onyx" });
    await a.sync();
    await b.sync();
    time.tick();
    b.set({ theme: "nord" });
    time.tick();
    a.set({ theme: "dracula" });
    await b.sync(); // nord reaches the database first...
    await a.sync(); // ...but dracula was changed later
    await b.sync();
    expect(a.settings.theme).toBe("dracula");
    expect(b.settings.theme).toBe("dracula");
  });

  test("nothing changed: nothing is sent", async () => {
    const { a } = setup();
    a.set({ theme: "onyx" });
    await a.sync();
    expect((await a.sync()).pushed).toBe(0);
  });
});

describe("files", () => {
  test("a new agent reaches the other machine", async () => {
    const { a, b } = setup();
    a.write("agentes", "tutor.md", "tutor v1");
    await a.sync();
    const r = await b.sync();
    expect(r.pulled.agentes).toBe(1);
    expect(b.read("agentes", "tutor.md")).toBe("tutor v1");
  });

  test("an edit on one side replaces the other's copy", async () => {
    const { a, b, time } = setup();
    a.write("orquestracao", "entrega.md", "v1");
    await a.sync();
    await b.sync();
    time.tick();
    b.write("orquestracao", "entrega.md", "v2");
    await b.sync();
    await a.sync();
    expect(a.read("orquestracao", "entrega.md")).toBe("v2");
  });

  test("a deletion spreads and the file does not come back", async () => {
    const { a, b } = setup();
    a.write("agentes", "foco.md", "foco");
    await a.sync();
    await b.sync();
    a.remove("agentes", "foco.md");
    await a.sync();
    await b.sync();
    expect(b.has("agentes", "foco.md")).toBe(false);
    await b.sync();
    await a.sync();
    expect(a.has("agentes", "foco.md")).toBe(false);
  });

  test("edited on one side, deleted on the other: the edit wins", async () => {
    const { a, b, time } = setup();
    a.write("agentes", "foco.md", "v1");
    await a.sync();
    await b.sync();
    time.tick();
    b.write("agentes", "foco.md", "v2");
    a.remove("agentes", "foco.md");
    await a.sync(); // tombstone first
    await b.sync(); // the edit puts it back
    await a.sync();
    expect(a.read("agentes", "foco.md")).toBe("v2");
  });

  test("deleted here after the other machine already sent an edit: the edit comes back", async () => {
    const { a, b, time } = setup();
    a.write("agentes", "foco.md", "v1");
    await a.sync();
    await b.sync();
    time.tick();
    b.write("agentes", "foco.md", "v2");
    await b.sync(); // the edit reaches the database first
    a.remove("agentes", "foco.md");
    await a.sync();
    expect(a.read("agentes", "foco.md")).toBe("v2");
  });

  test("an agent edited on both keeps the newer and saves the other as a conflict copy", async () => {
    const { a, b, time } = setup();
    a.write("agentes", "tutor.md", "v1");
    await a.sync();
    await b.sync();
    time.tick();
    a.write("agentes", "tutor.md", "versão do pessoal");
    await a.sync();
    time.tick();
    b.write("agentes", "tutor.md", "versão do trabalho");
    const r = await b.sync();
    expect(r.conflicts).toEqual(["agentes/tutor (conflito pessoal).md"]);
    expect(b.read("agentes", "tutor.md")).toBe("versão do trabalho");
    expect(b.read("agentes", "tutor (conflito pessoal).md")).toBe("versão do pessoal");
    await a.sync();
    expect(a.list("agentes")).toEqual(["tutor (conflito pessoal).md", "tutor.md"]);
    expect(a.read("agentes", "tutor.md")).toBe("versão do trabalho");
  });

  test("a ticket edited on both: the newer wins with no copy (the copy would repeat the id)", async () => {
    const { a, b, time } = setup();
    a.write("tickets", "T-0001 x.md", ticket(1, "x"));
    await a.sync();
    await b.sync();
    time.tick();
    a.write("tickets", "T-0001 x.md", ticket(1, "x") + "\nA");
    await a.sync();
    time.tick();
    b.write("tickets", "T-0001 x.md", ticket(1, "x") + "\nB");
    const r = await b.sync();
    expect(r.conflicts).toEqual([]);
    expect(b.list("tickets")).toEqual(["T-0001 x.md"]);
  });

  test("two machines open ticket #1 while apart: one of them becomes #2", async () => {
    const { a, b } = setup();
    a.write("tickets", "T-0001 alfa.md", ticket(1, "alfa"));
    b.write("tickets", "T-0001 beta.md", ticket(1, "beta"));
    await a.sync();
    await b.sync();
    await a.sync();
    expect(a.list("tickets")).toEqual(["T-0001 alfa.md", "T-0002 beta.md"]);
    expect(b.list("tickets")).toEqual(["T-0001 alfa.md", "T-0002 beta.md"]);
    expect(a.read("tickets", "T-0002 beta.md")).toContain("id: 2");
  });

  test("only .md files at the top of each folder sync", async () => {
    const { a, b } = setup();
    a.write("agentes", "notas.txt", "x");
    a.write("agentes", ".oculto.md", "x");
    await a.sync();
    await b.sync();
    expect(b.list("agentes")).toEqual([]);
  });
});

describe("tickets", () => {
  test("a new ticket is saved in the database and reaches the other machine", async () => {
    const { a, b, store } = setup();
    const t = openTicket("Corrigir login", "o login falha", "x", a.roots.tickets);
    await a.sync();
    expect(store.tickets.get(t.uid)?.status).toBe("pendente");
    const r = await b.sync();
    expect(r.pulled.tickets).toBe(1);
    const got = listTickets(undefined, b.roots.tickets);
    expect(got.map((x) => x.uid)).toEqual([t.uid]);
    expect(got[0]!.title).toBe("Corrigir login");
  });

  test("finishing here marks it finalizado in the database and on the other machine", async () => {
    const { a, b, store } = setup();
    const t = openTicket("Entrega", "testes", "x", a.roots.tickets);
    await a.sync();
    await b.sync();
    updateTicket(t.id, { status: "finalizado", result: "ok" }, a.roots.tickets);
    await a.sync();
    const row = store.tickets.get(t.uid)!;
    expect(row.status).toBe("finalizado");
    expect(row.result).toBe("ok");
    await b.sync();
    const got = listTickets(undefined, b.roots.tickets);
    expect(got[0]!.status).toBe("finalizado");
    expect(got[0]!.result).toBe("ok");
  });

  test("prose typed into a note by hand is not lost", async () => {
    const { a, b } = setup();
    const t = openTicket("Ajuste", "algo", "x", a.roots.tickets);
    await a.sync();
    await b.sync();
    const path = listTickets(undefined, a.roots.tickets)[0]!.path;
    a.write("tickets", path.slice(path.lastIndexOf("/") + 1), readFileSync(path, "utf8") + "\nnota livre no Obsidian\n");
    await a.sync();
    await b.sync();
    const got = listTickets(undefined, b.roots.tickets)[0]!;
    expect(got.uid).toBe(t.uid);
    expect(readFileSync(got.path, "utf8")).toContain("nota livre no Obsidian");
  });

  test("a title change renames the note on the other machine without duplicating it", async () => {
    const { a, b } = setup();
    const t = openTicket("Nome antigo", "algo", "x", a.roots.tickets);
    await a.sync();
    await b.sync();
    updateTicket(t.id, { title: "Nome novo" }, a.roots.tickets);
    await a.sync();
    await b.sync();
    const got = listTickets(undefined, b.roots.tickets);
    expect(got).toHaveLength(1);
    expect(got[0]!.title).toBe("Nome novo");
    expect(got[0]!.path.endsWith("T-0001 Nome novo.md")).toBe(true);
  });
});

describe("usage", () => {
  test("each answer is uploaded once and every machine sees all of them", async () => {
    const { a, b, store } = setup();
    const row = { machine: "pessoal", project: "p", model: "free", provider: "free", tokens_in: 1, tokens_out: 2, cache_read: 0, cost_usd: 0, duration_ms: 500, ok: true };
    recordUsage(row, a.usageFile);
    recordUsage(row, a.usageFile);
    expect(a.engine.localChanged()).toBe(true);
    await a.sync();
    await a.sync();
    expect(store.usage.size).toBe(2);
    expect(a.engine.localChanged()).toBe(false);
    recordUsage({ ...row, machine: "trabalho" }, b.usageFile);
    const all = await b.engine.usage(new Date(0));
    expect(all.map((r) => r.machine).sort()).toEqual(["pessoal", "pessoal", "trabalho"]);
  });
});

describe("free quota", () => {
  test("each machine uploads its count and reads the others' sum", async () => {
    const { a, b, time } = setup();
    for (let i = 0; i < 3; i++) noteFreeRequest(time.now(), a.freeFile);
    for (let i = 0; i < 2; i++) noteFreeRequest(time.now(), b.freeFile);
    expect((await a.sync()).free).toEqual({ day: "2026-12-13", mine: 3, others: 0 });
    expect((await b.sync()).free).toEqual({ day: "2026-12-13", mine: 2, others: 3 });
    expect((await a.sync()).free).toEqual({ day: "2026-12-13", mine: 3, others: 2 });
    for (let i = 0; i < 5; i++) noteFreeRequest(time.now(), a.freeFile);
    expect((await a.sync()).free).toEqual({ day: "2026-12-13", mine: 8, others: 2 });
  });
});

describe("secrets", () => {
  const keyFile = (m: ReturnType<typeof machine>, name: string) => join(m.roots.agentes, "..", "config", name);
  const writeKey = (m: ReturnType<typeof machine>, name: string, text: string, time: ReturnType<typeof clock>) => {
    mkdirSync(join(m.roots.agentes, "..", "config"), { recursive: true });
    writeFileSync(keyFile(m, name), text);
    utimesSync(keyFile(m, name), time.now(), time.now());
  };

  test("a key set on one computer arrives on the other, encrypted in the database, mode 600", async () => {
    const store = memoryStore();
    const time = clock();
    const a = machine("casa", store, time);
    const b = machine("trabalho", store, time);
    writeKey(a, "deepseek.key", "sk-segredo-a\n", time);
    writeKey(a, "sandbase-b.key", "sk-segredo-b\n", time);
    await a.sync();
    expect([...store.secrets.values()].some((x) => x.cipher.includes("segredo"))).toBe(false);
    const r = await b.sync();
    expect(r.secrets).toEqual({ pulled: 2, failed: [] });
    expect(readFileSync(keyFile(b, "deepseek.key"), "utf8")).toBe("sk-segredo-a\n");
    expect(statSync(keyFile(b, "sandbase-b.key")).mode & 0o777).toBe(0o600);
  });

  test("a key changed later wins; a deleted key comes back instead of being deleted elsewhere", async () => {
    const store = memoryStore();
    const time = clock();
    const a = machine("casa", store, time);
    const b = machine("trabalho", store, time);
    writeKey(a, "sandbase.key", "sk-velha\n", time);
    await a.sync();
    await b.sync();
    time.tick();
    writeKey(b, "sandbase.key", "sk-nova\n", time);
    await b.sync();
    await a.sync();
    expect(readFileSync(keyFile(a, "sandbase.key"), "utf8")).toBe("sk-nova\n");
    unlinkSync(keyFile(a, "sandbase.key"));
    await a.sync();
    await b.sync();
    expect(readFileSync(keyFile(a, "sandbase.key"), "utf8")).toBe("sk-nova\n");
    expect(readFileSync(keyFile(b, "sandbase.key"), "utf8")).toBe("sk-nova\n");
  });

  test("another neon.url cannot decrypt: reports it and writes nothing", async () => {
    const store = memoryStore();
    const time = clock();
    const a = machine("casa", store, time);
    const c = machine("outro", store, time, "postgres://outra-url");
    writeKey(a, "deepseek.key", "sk-segredo\n", time);
    await a.sync();
    const r = await c.sync();
    expect(r.secrets).toEqual({ pulled: 0, failed: ["deepseek.key"] });
    expect(existsSync(keyFile(c, "deepseek.key"))).toBe(false);
  });
});
