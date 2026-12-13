/**
 * File edits made by Claude's tools (Edit, Write, MultiEdit, NotebookEdit):
 * which file a tool call touches, snapshots for undo, restoring a turn, and
 * the single text field of a tool call that the inline editor lets you change.
 *
 * No React here: these are plain functions over blocks and the file system.
 */
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { Block, DiffInfo, ToolBlock } from "../state/types.js";

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** The absolute path a file-editing tool call writes to, or undefined for other tools. */
export function editedPath(cwd: string, tool: string, input: Record<string, unknown>): string | undefined {
  if (!EDIT_TOOLS.has(tool)) return undefined;
  const p = input.file_path ?? input.notebook_path;
  if (typeof p !== "string" || !p) return undefined;
  return isAbsolute(p) ? p : resolve(cwd, p);
}

/** The file's text, or null when it does not exist or cannot be read. */
export function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** The text/tool blocks of the Claude turn that starts at `firstId`. */
export function turnBlocks(blocks: Block[], firstId: string): Block[] {
  const start = blocks.findIndex((b) => b.id === firstId);
  if (start < 0) return [];
  const out: Block[] = [];
  for (const b of blocks.slice(start)) {
    if (b.kind !== "text" && b.kind !== "tool") break;
    out.push(b);
  }
  return out;
}

export interface RestoreResult {
  /** Files put back, as shown to the user (relative to cwd when inside it). */
  restored: string[];
  /** Files left alone, with the reason when writing failed. */
  skipped: string[];
  /** Tool block ids whose edit was undone. */
  undone: string[];
}

/**
 * Restores the files Claude edited in a turn, newest edit first. A file that
 * changed again afterwards (by you or anything else) is left alone.
 */
export function restoreTurn(blocks: Block[], firstId: string, cwd: string): RestoreResult {
  const edits = turnBlocks(blocks, firstId)
    .filter((b): b is ToolBlock => b.kind === "tool" && b.status === "ok" && !b.undone && b.snapshot?.after !== undefined)
    .reverse();
  const out: RestoreResult = { restored: [], skipped: [], undone: [] };
  for (const b of edits) {
    const snap = b.snapshot!;
    const shown = relative(cwd, snap.path).startsWith("..") ? snap.path : relative(cwd, snap.path);
    if (readOrNull(snap.path) !== snap.after) {
      out.skipped.push(shown);
      continue;
    }
    try {
      if (snap.before === null) unlinkSync(snap.path);
      else writeFileSync(snap.path, snap.before);
      out.undone.push(b.id);
      if (!out.restored.includes(shown)) out.restored.push(shown);
    } catch (err) {
      out.skipped.push(`${shown} (${(err as Error).message})`);
    }
  }
  return out;
}

/** The part of a tool call you can edit: the command, the new text, or the whole input as JSON. */
export function editableField(input: Record<string, unknown>, tool: string): string {
  if (tool === "Bash" && typeof input.command === "string") return input.command;
  if (tool === "Edit" && typeof input.new_string === "string") return input.new_string;
  if (tool === "Write" && typeof input.content === "string") return input.content;
  return JSON.stringify(input, null, 2);
}

/** `input` with its editable field replaced by `value`; undefined when a JSON input does not parse. */
export function withEditedField(input: Record<string, unknown>, tool: string, value: string): Record<string, unknown> | undefined {
  if (tool === "Bash") return { ...input, command: value };
  if (tool === "Edit") return { ...input, new_string: value };
  if (tool === "Write") return { ...input, content: value };
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** A diff preview updated to show `text` as the added lines (after you edit an applied change). */
export function patchedDiff(d: DiffInfo | undefined, text: string): DiffInfo | undefined {
  if (!d) return d;
  const lines = text.split("\n");
  return { ...d, added: lines.slice(0, 30), hidden: Math.max(0, lines.length - 30) };
}
