import { describe, expect, test } from "bun:test";
import { parseSessionNote } from "./sessionNotes.js";

const sample = `---
session_id: aac2f38c-1234
projeto: /home/oliver/.cache/deepseek/work/2026-12-18-568f3213
inicio: 2026-12-18T10:14
atualizado: 2026-12-18T10:16
trocas: 2
handoff: nao
tags: [claude, sessao]
---

# finaliza o ticket de historico
`;

describe("parseSessionNote", () => {
  test("reads the frontmatter and title of a note", () => {
    const note = parseSessionNote(sample, "/vault/Claude/Sessoes/note.md");
    expect(note).toEqual({
      id: "aac2f38c-1234",
      title: "finaliza o ticket de historico",
      project: "/home/oliver/.cache/deepseek/work/2026-12-18-568f3213",
      started: "2026-12-18T10:14",
      turns: 2,
      path: "/vault/Claude/Sessoes/note.md",
    });
  });

  test("returns undefined without session_id", () => {
    expect(parseSessionNote("---\nprojeto: /tmp/x\n---\n# title\n", "/tmp/a.md")).toBeUndefined();
  });
});
