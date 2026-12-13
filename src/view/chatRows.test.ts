import { describe, expect, test } from "bun:test";
import type { Block, Tab } from "../state/types.js";
import { themes } from "../theme.js";
import { buildChat } from "./chatRows.js";

function tab(blocks: Block[]): Tab {
  return {
    id: "t",
    cwd: "/tmp",
    name: "tmp",
    blocks,
    busy: false,
    thinking: false,
    queue: [],
    pendingContext: [],
    mcp: [],
    slashCommands: [],
    contextFiles: [],
    tasks: [],
    tokensIn: 0,
    tokensOut: 0,
    cacheRead: 0,
    contextUsed: 0,
    contextWindow: 200_000,
    mode: "agent",
    alwaysAllow: [],
    conversations: [],
  };
}

const tool: Block = { kind: "tool", id: "tool1", name: "Read", input: {}, status: "ok", startedAt: 1, expanded: false };

describe("message selection", () => {
  test("each visible message is a reply target, in order, and a tool stays a tool", () => {
    const layout = buildChat(
      tab([
        { kind: "user", id: "u1", text: "primeira" },
        tool,
        { kind: "text", id: "a4", text: "mensagem quatro sobre o cache" },
        { kind: "user", id: "u2", text: "e a outra?", reply: { blockId: "a4", author: "claude", excerpt: "mensagem quatro sobre o cache" } },
      ]),
      80,
      themes[0]!,
      { frame: "·", details: false, expanded: new Set() },
    );
    const ids = [...layout.toolRows.keys()];
    expect(ids).toContain("msg:u1");
    expect(ids).toContain("msg:a4");
    expect(ids).toContain("msg:u2");
    expect(ids).toContain("group:tool1");
    expect(ids.indexOf("msg:u1")).toBeLessThan(ids.indexOf("msg:a4"));
    expect(ids.indexOf("msg:a4")).toBeLessThan(ids.indexOf("msg:u2"));
    const quoted = layout.rows.some((r) => r.segs.some((s) => s.text.includes("mensagem quatro sobre o cache")));
    expect(quoted).toBe(true);
  });
});
