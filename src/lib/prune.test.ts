import { describe, expect, test } from "bun:test";
import { pruneMessages } from "./prune.js";

const big = "x".repeat(5000);

function turn(n: number, size = big) {
  return [
    { role: "user", content: "faça algo" },
    { role: "assistant", content: [{ type: "tool_use", id: `t${n}`, name: "Bash", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: `t${n}`, content: `${size}\nsegunda linha` }] },
    { role: "assistant", content: [{ type: "text", text: `feito ${n}` }] },
  ];
}

describe("pruneMessages", () => {
  test("old big tool results become a one-line note, recent ones stay", () => {
    const messages = Array.from({ length: 6 }, (_, i) => turn(i)).flat();
    const { body, stats } = pruneMessages({ messages }, { keepRecent: 3, maxChars: 2000 });

    // Each turn is 4 messages, so user turns start at 0,4,8,12,16,20; cutoff 12 prunes turns 0..2.
    expect(stats.pruned).toBe(3);
    const results = body.messages.filter((m: any) => m.role === "user" && Array.isArray(m.content) && m.content[0]?.type === "tool_result");
    const prunedResults = results.filter((m: any) => String(m.content[0].content).startsWith("[podado:"));
    expect(prunedResults).toHaveLength(3);
    // A pruned block keeps its tool_use_id: the API rejects a tool_use without a matching result.
    expect(prunedResults[0].content[0].tool_use_id).toBe("t0");
    expect(String(prunedResults[0].content[0].content)).toContain("Bash");
    // The recent window keeps its bodies untouched.
    expect(results.at(-1)!.content[0].content).toBe(big + "\nsegunda linha");
  });

  test("small tool results are left alone", () => {
    const messages = Array.from({ length: 6 }, (_, i) => turn(i, "ok")).flat();
    const { stats } = pruneMessages({ messages }, { keepRecent: 3, maxChars: 2000 });
    expect(stats.pruned).toBe(0);
  });

  test("short conversations keep their recent window", () => {
    // 2 user turns; keeping the last 1 intact leaves the older one pruned.
    const messages = Array.from({ length: 2 }, (_, i) => turn(i)).flat();
    const { body, stats } = pruneMessages({ messages }, { keepRecent: 1, maxChars: 2000 });
    expect(stats.pruned).toBe(1);
    expect(String(body.messages.at(-2).content[0].content)).toBe(big + "\nsegunda linha");
  });

  test("a body without messages passes through", () => {
    const { body, stats } = pruneMessages({ model: "x" });
    expect(stats.pruned).toBe(0);
    expect(body.model).toBe("x");
  });
});
