import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import type { Block } from "../state/types.js";
import { asidePrompt, copySessionFile, hasAsides, markOffset, peelAside, restoreFocusFile, snapshotFocus, withAside, withoutAsides, ASIDE_MARK } from "./aside.js";

const user = (id: string, text: string, aside?: boolean): Block => ({ kind: "user", id, text, ...(aside ? { aside: true } : {}) });
const text = (id: string, body: string): Block => ({ kind: "text", id, text: body });

describe("aside mark", () => {
  test("round-trips the question without the mark", () => {
    const sent = withAside("qual o atalho de copiar?");
    expect(peelAside(sent)).toEqual({ text: "qual o atalho de copiar?", aside: true });
    expect(sent.startsWith(ASIDE_MARK)).toBe(true);
  });

  test("a normal message is not an aside", () => {
    expect(peelAside("segue o plano")).toEqual({ text: "segue o plano", aside: false });
  });
});

describe("withoutAsides", () => {
  test("drops every aside and the answer after it, and keeps the focus", () => {
    const blocks = [
      user("u1", "faz a tela"),
      text("a1", "feita"),
      user("u2", "e o atalho?", true),
      text("a2", "ctrl+c"),
      user("u3", "outra dúvida", true),
      text("a3", "é esse"),
    ];
    expect(hasAsides(blocks)).toBe(true);
    expect(withoutAsides(blocks).map((b) => b.id)).toEqual(["u1", "a1"]);
  });

  test("an aside in the middle does not take the later focus with it", () => {
    const blocks = [user("u1", "foco"), user("u2", "à parte", true), text("a2", "resposta"), user("u3", "continua")];
    expect(withoutAsides(blocks).map((b) => b.id)).toEqual(["u1", "u3"]);
  });
});

describe("asidePrompt", () => {
  test("shows the conversation and then the question, and tells the model not to change course", () => {
    const prompt = asidePrompt([user("u1", "estamos na tela de login"), text("a1", "o botão ficou azul")], "qual a cor?");
    expect(prompt).toContain("Você: estamos na tela de login");
    expect(prompt).toContain("Agente: o botão ficou azul");
    expect(prompt).toContain("qual a cor?");
    expect(prompt).toContain(ASIDE_MARK);
    expect(prompt.indexOf("login")).toBeLessThan(prompt.indexOf("qual a cor?"));
  });
});

describe("session file cut", () => {
  test("a snapshot restores the file to before the aside, and a second aside does not move the cut", async () => {
    const dir = await mkdtemp(join(tmpdir(), "phoenix-aside-"));
    try {
      const file = join(dir, "session.jsonl");
      const backup = join(dir, "focus.jsonl");
      await writeFile(file, `{"type":"user","message":{"content":"foco"}}\n`);
      await snapshotFocus(file, backup);
      await writeFile(file, `{"type":"user","message":{"content":"${ASIDE_MARK}"}}\n`, { flag: "a" });
      await snapshotFocus(file, backup);
      expect(await restoreFocusFile(file, backup)).toBe(true);
      expect(await readFile(file, "utf8")).toBe(`{"type":"user","message":{"content":"foco"}}\n`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("without a snapshot, the cut is the first aside record", async () => {
    const dir = await mkdtemp(join(tmpdir(), "phoenix-aside-"));
    try {
      const file = join(dir, "session.jsonl");
      const backup = join(dir, "missing.jsonl");
      const head = `{"type":"user","message":{"content":"foco"}}\n`;
      const aside = `{"type":"user","message":{"content":"${ASIDE_MARK} dúvida"}}\n{"type":"assistant"}\n`;
      await writeFile(file, head + aside);
      expect(await markOffset(file)).toBe(Buffer.byteLength(head));
      expect(await restoreFocusFile(file, backup)).toBe(true);
      expect(await readFile(file, "utf8")).toBe(head);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a session that is only an aside is not resumed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "phoenix-aside-"));
    try {
      const file = join(dir, "session.jsonl");
      await writeFile(file, `{"type":"user","message":{"content":"${ASIDE_MARK}"}}\n`);
      expect(await restoreFocusFile(file, join(dir, "missing.jsonl"))).toBe(false);
      await expect(readFile(file, "utf8")).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a partial trailing line is not part of the copy", async () => {
    const dir = await mkdtemp(join(tmpdir(), "phoenix-aside-"));
    try {
      const file = join(dir, "session.jsonl");
      const backup = join(dir, "focus.jsonl");
      await writeFile(file, `{"type":"user"}\n{"type":"assista`);
      expect(await copySessionFile(file, backup)).toBe(true);
      expect(await readFile(backup, "utf8")).toBe(`{"type":"user"}\n`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
