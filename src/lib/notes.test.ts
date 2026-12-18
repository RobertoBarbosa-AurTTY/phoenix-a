import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixText, createNote, listNotes, notesDir } from "./notes.js";

const temps: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "phx-notes-"));
  temps.push(d);
  return d;
}

afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("listNotes", () => {
  test("lists .md notes newest first and ignores other files", () => {
    const dir = tempDir();
    const old = join(dir, "old.md");
    const recent = join(dir, "recent.md");
    writeFileSync(old, "# old\n");
    writeFileSync(recent, "# recent\n");
    writeFileSync(join(dir, "image.png"), "x");
    writeFileSync(join(dir, "text.txt"), "x");
    const t = Date.parse("2026-01-01T10:00:00Z") / 1000;
    utimesSync(old, t, t);
    utimesSync(recent, t + 3600, t + 3600);

    const list = listNotes(dir);
    expect(list.map((n) => n.title)).toEqual(["recent", "old"]);
    expect(list[0]!.path).toBe(recent);
    expect(list[0]!.mtime).toBeGreaterThan(list[1]!.mtime);
  });

  test("missing folder returns an empty list", () => {
    const dir = join(tempDir(), "nao-existe");
    expect(listNotes(dir)).toEqual([]);
  });
});

describe("createNote", () => {
  test("sanitizes the title, creates the folder and writes the header", () => {
    const dir = join(tempDir(), "sub", "notes");
    const path = createNote('  My/Text:  "test"  <ok>  ', dir);
    expect(path).toBe(join(dir, "MyText test ok.md"));
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("# MyText test ok\n\n");
  });

  test("duplicate title adds a counter suffix", () => {
    const dir = tempDir();
    const first = createNote("idea", dir);
    const second = createNote("idea", dir);
    const third = createNote("idea", dir);
    expect(first).toBe(join(dir, "idea.md"));
    expect(second).toBe(join(dir, "idea 2.md"));
    expect(third).toBe(join(dir, "idea 3.md"));
    expect(readFileSync(second, "utf8")).toBe("# idea\n\n");
  });

  test("empty title after cleaning throws", () => {
    const dir = tempDir();
    expect(() => createNote("  ///  ", dir)).toThrow("give the note a title");
    expect(() => createNote("", dir)).toThrow("give the note a title");
  });

  test("limits the name to 80 characters", () => {
    const dir = tempDir();
    const path = createNote("a".repeat(120), dir);
    const title = listNotes(dir)[0]!.title;
    expect(title.length).toBe(80);
    expect(path.endsWith(".md")).toBe(true);
  });
});

describe("notesDir", () => {
  test("uses PHX_NOTES_DIR when set and expands ~", () => {
    const prev = process.env.PHX_NOTES_DIR;
    try {
      process.env.PHX_NOTES_DIR = "/tmp/somewhere";
      expect(notesDir()).toBe("/tmp/somewhere");
      process.env.PHX_NOTES_DIR = "~/notes-test";
      expect(notesDir()).not.toContain("~");
      expect(notesDir().endsWith("/notes-test")).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.PHX_NOTES_DIR;
      else process.env.PHX_NOTES_DIR = prev;
    }
  });
});

describe("fixText", () => {
  test("returns the corrected text trimmed", async () => {
    const seen: string[] = [];
    const out = await fixText("  helo world  ", async (text) => {
      seen.push(text);
      return "\n  Hello, world.  \n";
    });
    expect(seen).toEqual(["  helo world  "]);
    expect(out).toBe("Hello, world.");
  });

  test("empty output rejects", async () => {
    await expect(fixText("text", async () => "   \n")).rejects.toThrow();
  });
});
