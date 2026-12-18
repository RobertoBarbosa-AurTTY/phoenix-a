import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import type { Block } from "../state/types.js";
import { copySessionFile, hasAsides, markOffset, peelAside, restoreFocusFile, snapshotFocus, withAside, withoutAsides, ASIDE_MARK } from "./aside.js";

const user = (id: string, text: string, aside?: boolean): Block => ({ kind: "user", id, text, ...(aside ? { aside: true } : {}) });
const text = (id: string, body: string): Block => ({ kind: "text", id, text: body });

describe("aside mark", () => {
  test("round-trips the question without the mark", () => {
    const sent = withAside("what is the copy shortcut?");
    expect(peelAside(sent)).toEqual({ text: "what is the copy shortcut?", aside: true });
    expect(sent.startsWith(ASIDE_MARK)).toBe(true);
  });

  test("a normal message is not an aside", () => {
    expect(peelAside("follow the plan")).toEqual({ text: "follow the plan", aside: false });
  });
});

describe("withoutAsides", () => {
  test("drops every aside and the answer after it, and keeps the focus", () => {
    const blocks = [
      user("u1", "build the screen"),
      text("a1", "built"),
      user("u2", "and the shortcut?", true),
      text("a2", "ctrl+c"),
      user("u3", "another question", true),
      text("a3", "that one"),
    ];
    expect(hasAsides(blocks)).toBe(true);
    expect(withoutAsides(blocks).map((b) => b.id)).toEqual(["u1", "a1"]);
  });

  test("an aside in the middle does not take the later focus with it", () => {
    const blocks = [user("u1", "focus"), user("u2", "aside", true), text("a2", "answer"), user("u3", "go on")];
    expect(withoutAsides(blocks).map((b) => b.id)).toEqual(["u1", "u3"]);
  });
});

describe("session file cut", () => {
  test("a snapshot restores the file to before the aside, and a second aside does not move the cut", async () => {
    const dir = await mkdtemp(join(tmpdir(), "phoenix-aside-"));
    try {
      const file = join(dir, "session.jsonl");
      const backup = join(dir, "focus.jsonl");
      await writeFile(file, `{"type":"user","message":{"content":"focus"}}\n`);
      await snapshotFocus(file, backup);
      await writeFile(file, `{"type":"user","message":{"content":"${ASIDE_MARK}"}}\n`, { flag: "a" });
      await snapshotFocus(file, backup);
      expect(await restoreFocusFile(file, backup)).toBe(true);
      expect(await readFile(file, "utf8")).toBe(`{"type":"user","message":{"content":"focus"}}\n`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("without a snapshot, the cut is the first aside record", async () => {
    const dir = await mkdtemp(join(tmpdir(), "phoenix-aside-"));
    try {
      const file = join(dir, "session.jsonl");
      const backup = join(dir, "missing.jsonl");
      const head = `{"type":"user","message":{"content":"focus"}}\n`;
      const aside = `{"type":"user","message":{"content":"${ASIDE_MARK} question"}}\n{"type":"assistant"}\n`;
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
