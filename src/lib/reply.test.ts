import { describe, expect, test } from "bun:test";
import { excerptOf, peelReply, replyFromBlock, withReply } from "./reply.js";
import type { Block, ReplyRef } from "../state/types.js";

const reply: ReplyRef = { blockId: "b4", author: "claude", excerpt: "o cache da quarta mensagem fica no prefixo" };

describe("withReply / peelReply", () => {
  test("a reply round-trips into the quote and the question", () => {
    const sent = withReply("isso vale para o prefixo ou para a resposta?", reply);
    const peeled = peelReply(sent);
    expect(peeled.text).toBe("isso vale para o prefixo ou para a resposta?");
    expect(peeled.reply).toEqual({ blockId: "", author: "claude", excerpt: reply.excerpt });
  });

  test("a normal message is not treated as a reply", () => {
    expect(peelReply("só uma dúvida")).toEqual({ text: "só uma dúvida" });
    expect(withReply("só uma dúvida")).toBe("só uma dúvida");
  });

  test("the anchor says the question is about that message, not the later ones", () => {
    const sent = withReply("qual era o número?", reply);
    expect(sent.startsWith("[A dúvida abaixo é sobre esta mensagem específica do histórico (de claude)")).toBe(true);
    expect(sent).toContain("> o cache da quarta mensagem fica no prefixo");
    expect(sent.endsWith("qual era o número?")).toBe(true);
  });
});

describe("excerptOf / replyFromBlock", () => {
  test("markdown and fences collapse into one short line", () => {
    const text = "### título\n\nveja `cache` e\n```ts\nconst x = 1\n```\n> citação";
    const excerpt = excerptOf(text);
    expect(excerpt.includes("\n")).toBe(false);
    expect(excerpt).toContain("título");
    expect(excerpt).toContain("const x = 1");
  });

  test("an assistant message quotes its text; a tool call is not a message", () => {
    const text: Block = { kind: "text", id: "a4", text: "mensagem quatro sobre o cache" };
    expect(replyFromBlock(text)).toEqual({ blockId: "a4", author: "claude", excerpt: "mensagem quatro sobre o cache" });
    const tool: Block = { kind: "tool", id: "t", name: "Read", input: {}, status: "ok", startedAt: 0, expanded: false };
    expect(replyFromBlock(tool)).toBeUndefined();
  });
});
