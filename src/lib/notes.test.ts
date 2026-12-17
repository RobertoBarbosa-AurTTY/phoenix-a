import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixText, createNote, listNotes, notesDir } from "./notes.js";

const temps: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "phx-notas-"));
  temps.push(d);
  return d;
}

afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("listNotes", () => {
  test("lists .md notes newest first and ignores other files", () => {
    const dir = tempDir();
    const old = join(dir, "antiga.md");
    const recent = join(dir, "nova.md");
    writeFileSync(old, "# antiga\n");
    writeFileSync(recent, "# nova\n");
    writeFileSync(join(dir, "imagem.png"), "x");
    writeFileSync(join(dir, "texto.txt"), "x");
    const t = Date.parse("2026-01-01T10:00:00Z") / 1000;
    utimesSync(old, t, t);
    utimesSync(recent, t + 3600, t + 3600);

    const list = listNotes(dir);
    expect(list.map((n) => n.title)).toEqual(["nova", "antiga"]);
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
    const path = createNote('  Meu/Texto:  "teste"  <ok>  ', dir);
    expect(path).toBe(join(dir, "MeuTexto teste ok.md"));
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, "utf8")).toBe("# MeuTexto teste ok\n\n");
  });

  test("duplicate title adds a counter suffix", () => {
    const dir = tempDir();
    const first = createNote("ideia", dir);
    const second = createNote("ideia", dir);
    const third = createNote("ideia", dir);
    expect(first).toBe(join(dir, "ideia.md"));
    expect(second).toBe(join(dir, "ideia 2.md"));
    expect(third).toBe(join(dir, "ideia 3.md"));
    expect(readFileSync(second, "utf8")).toBe("# ideia\n\n");
  });

  test("empty title after cleaning throws", () => {
    const dir = tempDir();
    expect(() => createNote("  ///  ", dir)).toThrow("dê um título à nota");
    expect(() => createNote("", dir)).toThrow("dê um título à nota");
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
  test("uses PHX_NOTAS_DIR when set and expands ~", () => {
    const prev = process.env.PHX_NOTAS_DIR;
    try {
      process.env.PHX_NOTAS_DIR = "/tmp/algunzinho";
      expect(notesDir()).toBe("/tmp/algunzinho");
      process.env.PHX_NOTAS_DIR = "~/notas-teste";
      expect(notesDir()).not.toContain("~");
      expect(notesDir().endsWith("/notas-teste")).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.PHX_NOTAS_DIR;
      else process.env.PHX_NOTAS_DIR = prev;
    }
  });
});

describe("fixText", () => {
  test("returns the corrected text trimmed", async () => {
    const seen: string[] = [];
    const out = await fixText("  ola mundo  ", async (texto) => {
      seen.push(texto);
      return "\n  Olá, mundo.  \n";
    });
    expect(seen).toEqual(["  ola mundo  "]);
    expect(out).toBe("Olá, mundo.");
  });

  test("empty output rejects", async () => {
    await expect(fixText("texto", async () => "   \n")).rejects.toThrow();
  });
});
