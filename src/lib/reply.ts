/**
 * Replying to one message in the thread (WhatsApp's quote).
 *
 * The chat shows a quote bar and a quoted bubble. The model receives a short
 * anchor in front of the question, naming that message, so the question is
 * about it rather than about whatever was said last. The rest of the
 * conversation stays in the session; the anchor only points.
 */
import type { Block, ReplyRef } from "../state/types.js";

const MARK_BEFORE = "[A dúvida abaixo é sobre esta mensagem específica do histórico (de ";
const MARK_AFTER = "), e não sobre as mensagens posteriores:]";

const PEELED =
  /^\[A dúvida abaixo é sobre esta mensagem específica do histórico \(de ([^)\n]*)\), e não sobre as mensagens posteriores:\]\n> ([^\n]*)\n\n([\s\S]*)$/;

/** One plain line, capped, identifying a message among the others in the thread. */
export function excerptOf(text: string, max = 200): string {
  const plain = text
    .replace(/```[^\n]*\n?|```/g, " ")
    .replace(/!\[[^\]]*]\([^)]*\)/g, " [imagem] ")
    .replace(/\[([^\]]*)]\([^)]*\)/g, "$1")
    .replace(/[#*_`~>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return "";
  if (plain.length <= max) return plain;
  return plain.slice(0, max - 1).trimEnd() + "…";
}

/** The quote for a user or assistant message; undefined when there is nothing to point at. */
export function replyFromBlock(block: Block): ReplyRef | undefined {
  if (block.kind === "user") {
    const excerpt = excerptOf(block.text) || (block.images?.length ? "[imagem]" : "");
    if (!excerpt) return undefined;
    return { blockId: block.id, author: "você", excerpt };
  }
  if (block.kind === "text") {
    const excerpt = excerptOf(block.text);
    if (!excerpt) return undefined;
    return { blockId: block.id, author: block.agent ?? "claude", excerpt };
  }
  return undefined;
}

/** The text the model receives: the anchor, then the user's words unchanged. */
export function withReply(text: string, reply?: ReplyRef): string {
  if (!reply) return text;
  const line = reply.excerpt.replace(/\s+/g, " ").trim();
  return `${MARK_BEFORE}${reply.author}${MARK_AFTER}\n> ${line}\n\n${text}`;
}

/**
 * Splits a stored user message back into the quote and the question.
 * Messages that are not replies come back unchanged.
 */
export function peelReply(text: string): { text: string; reply?: ReplyRef } {
  const m = text.match(PEELED);
  if (!m) return { text };
  return { text: m[3]!, reply: { blockId: "", author: m[1]!, excerpt: m[2]! } };
}
