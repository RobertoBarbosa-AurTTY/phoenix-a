import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTranscript } from "./history.js";

const line = (o: object) => JSON.stringify(o);

describe("readTranscript", () => {
  test("keeps what the user typed and the answer text, in order", () => {
    const dir = mkdtempSync(join(tmpdir(), "phx-transcript-"));
    writeFileSync(
      join(dir, "s1.jsonl"),
      [
        line({ type: "session-owner" }),
        line({ type: "user", message: { content: "<command-name>/clear</command-name>" } }),
        line({ type: "user", isMeta: true, message: { content: "caveat" } }),
        line({ type: "user", message: { content: "oi" } }),
        line({ type: "assistant", message: { content: [{ type: "thinking", thinking: "..." }] } }),
        line({ type: "assistant", message: { content: [{ type: "text", text: "Olá." }] } }),
        line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash" }] } }),
        line({ type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } }),
        line({ type: "assistant", message: { content: [{ type: "text", text: "Pronto." }] } }),
        line({ type: "user", isSidechain: true, message: { content: "subagent" } }),
        line({ type: "user", message: { content: [{ type: "text", text: "valeu" }] } }),
        "not json",
      ].join("\n"),
    );
    expect(readTranscript("/x", "s1", dir)).toEqual([
      { role: "user", text: "oi" },
      { role: "assistant", text: "Olá.\n\nPronto." },
      { role: "user", text: "valeu" },
    ]);
  });

  test("a session that is gone gives no messages", () => {
    expect(readTranscript("/x", "nope", mkdtempSync(join(tmpdir(), "phx-transcript-")))).toEqual([]);
  });
});
