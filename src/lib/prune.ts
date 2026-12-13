/**
 * History pruning: the request that reaches the provider carries the whole conversation.
 * Tool outputs (file reads, command stdout) are where the bulk of it lives, and after a
 * few turns the model no longer needs their body — only that the tool ran and what it was.
 *
 * Each old `tool_result` keeps its `tool_use_id` (the API requires a result for every
 * tool_use) but its content becomes a one-line note. The most recent turns are left
 * untouched, because that is where the reasoning happens.
 *
 * Used by the local proxy (src/proxy/server.ts), which only the providers without a
 * prompt cache go through: there, every resent token is paid in full.
 */

export interface PruneOptions {
  /** Whole turns kept intact at the end of the conversation (default 2). */
  keepRecent?: number;
  /** tool_result shorter than this many characters is left alone. */
  maxChars?: number;
}

export interface PruneStats {
  pruned: number;
  charsBefore: number;
  charsAfter: number;
}

type Block = Record<string, any>;

function textLength(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) return content.reduce((n, b) => n + (typeof b?.text === "string" ? b.text.length : 0), 0);
  if (content == null) return 0;
  return JSON.stringify(content).length;
}

function firstLine(content: unknown): string {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((b) => (typeof b?.text === "string" ? b.text : "")).join("\n")
        : "";
  return text.trim().split("\n")[0]?.slice(0, 120) ?? "";
}

/** Replaces the content of old tool results with a one-line note; leaves everything else as is. */
export function pruneMessages(body: any, opts: PruneOptions = {}): { body: any; stats: PruneStats } {
  const stats: PruneStats = { pruned: 0, charsBefore: 0, charsAfter: 0 };
  const messages: any[] = Array.isArray(body?.messages) ? body.messages : [];
  if (!messages.length) return { body, stats };

  const keepRecent = opts.keepRecent ?? 2;
  const maxChars = opts.maxChars ?? 2000;

  // Tool name by tool_use id, to name the note ("Read", "Bash"…).
  const names = new Map<string, string>();
  for (const m of messages) {
    if (!Array.isArray(m?.content)) continue;
    for (const b of m.content as Block[]) {
      if (b?.type === "tool_use" && typeof b.id === "string") names.set(b.id, String(b.name ?? "tool"));
    }
  }

  // A turn starts at a user message that is not only tool results (the user asking something).
  const turnStarts: number[] = [];
  messages.forEach((m, i) => {
    if (m?.role !== "user") return;
    // A plain-text user message is always a turn start; an array one only when it is
    // more than tool results (the API also sends the user's words alongside images).
    const content = m.content;
    if (typeof content === "string") {
      turnStarts.push(i);
      return;
    }
    if (!Array.isArray(content)) return;
    if (!content.every((b: Block) => b?.type === "tool_result")) turnStarts.push(i);
  });
  if (turnStarts.length <= keepRecent) return { body, stats };
  const cutoff = turnStarts[turnStarts.length - keepRecent]!;

  let changed = false;
  const pruned = messages.map((m, i) => {
    if (i >= cutoff || m?.role !== "user" || !Array.isArray(m.content)) return m;
    let touched = false;
    const content = (m.content as Block[]).map((b) => {
      if (b?.type !== "tool_result") return b;
      const len = textLength(b.content);
      if (len <= maxChars) return b;
      touched = true;
      stats.pruned++;
      stats.charsBefore += len;
      const name = names.get(b.tool_use_id) ?? "tool";
      const preview = firstLine(b.content);
      const note = `[podado: ${name} · ${len} caracteres${preview ? ` · ${preview}` : ""}]`;
      stats.charsAfter += note.length;
      return { ...b, content: note };
    });
    if (!touched) return m;
    changed = true;
    return { ...m, content };
  });

  if (!changed) return { body, stats };
  return { body: { ...body, messages: pruned }, stats };
}
