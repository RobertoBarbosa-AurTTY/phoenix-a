/**
 * A casual question that still sees the current conversation, then leaves it.
 *
 * The composer has a corner switch: "context" (the default) and "aside".
 * A side question is answered with the session's reasoning, and every such
 * question stays on screen until the next "context" message. That message drops them from
 * the transcript, so later turns stay on the work.
 *
 * Claude, DeepSeek and the free model keep one JSONL file per session. Before
 * the first aside we copy that file. The aside is sent on the live session
 * (the prefix cache still hits). The next in-context message stops the process
 * and puts the copy back, so the resumed session never contains the asides.
 * Rewriting a line in the middle would bust the cache; restoring a prefix does not.
 */
import { copyFile, mkdir, readFile, rm, stat, truncate, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Block } from "../state/types.js";

/** One line, so it survives inside a JSONL record and can be found again. */
export const ASIDE_MARK =
  "[Side question, outside the focus of this conversation. Answer from what the conversation already knows. You may look at files if needed, but do not edit anything or change the direction of the work.]";
const MARKS = [ASIDE_MARK];
const hasMark = (s: string | Buffer) => MARKS.some((m) => s.includes(m));

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PEELED = new RegExp(`^(?:${MARKS.map(escape).join("|")})\\n\\n([\\s\\S]*)$`);

/** The text the model receives for an aside on the live session. */
export function withAside(text: string): string {
  return `${ASIDE_MARK}\n\n${text}`;
}

/** Splits a stored user message. Messages that are not asides come back unchanged. */
export function peelAside(text: string): { text: string; aside: boolean } {
  const m = text.match(PEELED);
  if (!m) return { text, aside: false };
  return { text: m[1]!, aside: true };
}

function isAsideUser(block: Block): boolean {
  return block.kind === "user" && (!!block.aside || peelAside(block.text).aside);
}

/** True when the transcript still has an out-of-context question. */
export function hasAsides(blocks: Block[]): boolean {
  return blocks.some(isAsideUser);
}

/**
 * Drops every aside and the answer that follows it, up to the next in-context
 * question. In-context messages and what was said before the aside stay.
 */
export function withoutAsides(blocks: Block[]): Block[] {
  const out: Block[] = [];
  let skipping = false;
  for (const block of blocks) {
    if (block.kind === "user") {
      skipping = isAsideUser(block);
      if (skipping) continue;
    }
    if (skipping) continue;
    out.push(block);
  }
  return out;
}

/** Where the pre-aside copy of a Claude session file is kept. Not a project dir, so it is not a conversation. */
export function focusBackupPath(sessionId: string): string {
  return join(homedir(), ".config", "phoenix-a", "focus", `${sessionId}.jsonl`);
}

/** Copies a session file, dropping a trailing partial line. False when there is no file yet. */
export async function copySessionFile(file: string, backup: string): Promise<boolean> {
  let buf: Buffer;
  try {
    buf = await readFile(file);
  } catch {
    return false;
  }
  let end = buf.length;
  if (end > 0 && buf[end - 1] !== 0x0a) {
    const nl = buf.lastIndexOf(0x0a);
    if (nl < 0) return false;
    end = nl + 1;
  }
  await mkdir(dirname(backup), { recursive: true });
  await writeFile(backup, buf.subarray(0, end));
  return true;
}

/**
 * Remembers the session as it is now, once, before the first aside.
 * A later aside in the same streak must not move the cut forward.
 * If the file has no aside mark, an older copy is stale and is rewritten.
 */
export async function snapshotFocus(file: string, backup: string): Promise<void> {
  let buf: Buffer;
  try {
    buf = await readFile(file);
  } catch {
    return;
  }
  if (hasMark(buf)) {
    try {
      await stat(backup);
    } catch {
      // The mark is already in the file and the copy was lost. The cut is the mark itself.
    }
    return;
  }
  await copySessionFile(file, backup);
}

/** Byte offset of the first user record that carries the aside mark (current or legacy, unless `mark` is given). */
export async function markOffset(file: string, mark?: string): Promise<number | undefined> {
  let buf: Buffer;
  try {
    buf = await readFile(file);
  } catch {
    return undefined;
  }
  let start = 0;
  while (start < buf.length) {
    let end = buf.indexOf(0x0a, start);
    if (end < 0) end = buf.length;
    const line = buf.subarray(start, end).toString("utf8");
    if (line.includes('"type":"user"') && (mark ? line.includes(mark) : hasMark(line))) return start;
    start = end + 1;
    if (end === buf.length) break;
  }
  return undefined;
}

function keptAFocusedUser(head: string): boolean {
  return head.split("\n").some((line) => line.includes('"type":"user"') && !hasMark(line) && !line.includes("tool_result"));
}

/**
 * Puts the session file back to the last in-context turn.
 * True when that file should be resumed; false when the session was only asides.
 */
export async function restoreFocusFile(file: string, backup: string): Promise<boolean> {
  try {
    await stat(backup);
    await copyFile(backup, file);
    await rm(backup, { force: true });
    return true;
  } catch {
    // No copy: cut the file at the first aside record.
  }
  const at = await markOffset(file);
  if (at === undefined) return true;
  const head = at > 0 ? (await readFile(file)).subarray(0, at).toString("utf8") : "";
  if (!keptAFocusedUser(head)) {
    await rm(file, { force: true });
    await rm(backup, { force: true });
    return false;
  }
  await truncate(file, at);
  await rm(backup, { force: true });
  return true;
}
