import { describe, expect, test } from "bun:test";
import { excerptOf, peelReply, replyFromBlock, withReply } from "./reply.js";
import type { Block, ReplyRef } from "../state/types.js";

const reply: ReplyRef = { blockId: "b4", author: "claude", excerpt: "the cache of the fourth message stays in the prefix" };

describe("withReply / peelReply", () => {
  test("a reply round-trips into the quote and the question", () => {
    const sent = withReply("does this apply to the prefix or to the answer?", reply);
    const peeled = peelReply(sent);
    expect(peeled.text).toBe("does this apply to the prefix or to the answer?");
    expect(peeled.reply).toEqual({ blockId: "", author: "claude", excerpt: reply.excerpt });
  });

  test("a normal message is not treated as a reply", () => {
    expect(peelReply("just a question")).toEqual({ text: "just a question" });
    expect(withReply("just a question")).toBe("just a question");
  });

  test("the anchor says the question is about that message, not the later ones", () => {
    const sent = withReply("what was the number?", reply);
    expect(sent.startsWith("[The question below is about this specific message from the history (by claude)")).toBe(true);
    expect(sent).toContain("> the cache of the fourth message stays in the prefix");
    expect(sent.endsWith("what was the number?")).toBe(true);
  });
});

describe("excerptOf / replyFromBlock", () => {
  test("markdown and fences collapse into one short line", () => {
    const text = "### title\n\nsee `cache` and\n```ts\nconst x = 1\n```\n> quote";
    const excerpt = excerptOf(text);
    expect(excerpt.includes("\n")).toBe(false);
    expect(excerpt).toContain("title");
    expect(excerpt).toContain("const x = 1");
  });

  test("an assistant message quotes its text; a tool call is not a message", () => {
    const text: Block = { kind: "text", id: "a4", text: "message four about the cache" };
    expect(replyFromBlock(text)).toEqual({ blockId: "a4", author: "claude", excerpt: "message four about the cache" });
    const tool: Block = { kind: "tool", id: "t", name: "Read", input: {}, status: "ok", startedAt: 0, expanded: false };
    expect(replyFromBlock(tool)).toBeUndefined();
  });
});
