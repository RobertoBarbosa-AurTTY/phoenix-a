import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import type { DiffInfo } from "../state/types.js";

const MAX_LINES = 30;

/**
 * Builds the diff shown under an Edit/Write tool call. It must run before the
 * tool executes, while the file still holds the old text.
 */
export function computeDiff(cwd: string, tool: string, input: Record<string, unknown>): DiffInfo | undefined {
  const filePath = typeof input.file_path === "string" ? input.file_path : undefined;
  if (!filePath) return undefined;
  const abs = isAbsolute(filePath) ? filePath : resolve(cwd, filePath);
  const current = readOrUndefined(abs);

  if (tool === "Write" && typeof input.content === "string") {
    const added = input.content.replace(/\n$/, "").split("\n");
    const removed = current === undefined ? [] : current.replace(/\n$/, "").split("\n");
    return limit({ file: filePath, startLine: 1, removed, added, hidden: 0 });
  }

  if (tool === "Edit" && typeof input.old_string === "string" && typeof input.new_string === "string") {
    const oldStr = input.old_string;
    const newStr = input.new_string;
    if (current === undefined || !oldStr || !current.includes(oldStr)) {
      return limit({ file: filePath, startLine: 1, removed: oldStr.split("\n"), added: newStr.split("\n"), hidden: 0 });
    }
    // Widen the replacement to whole lines so the diff reads like a real one.
    const idx = current.indexOf(oldStr);
    const lineStart = current.lastIndexOf("\n", idx - 1) + 1;
    const endIdx = current.indexOf("\n", idx + oldStr.length);
    const lineEnd = endIdx === -1 ? current.length : endIdx;
    const oldFull = current.slice(lineStart, lineEnd);
    const newFull = current.slice(lineStart, idx) + newStr + current.slice(idx + oldStr.length, lineEnd);
    const lines = current.split("\n");
    const startLine = current.slice(0, lineStart).split("\n").length;
    const removedLines = oldFull.split("\n");
    return limit({
      file: filePath,
      startLine,
      before: lines[startLine - 2],
      removed: removedLines,
      added: newFull.split("\n"),
      after: lines[startLine - 1 + removedLines.length],
      hidden: 0,
    });
  }
  return undefined;
}

function limit(d: DiffInfo): DiffInfo {
  const total = d.removed.length + d.added.length;
  if (total <= MAX_LINES) return d;
  const removed = d.removed.slice(0, Math.min(d.removed.length, MAX_LINES / 2));
  const added = d.added.slice(0, MAX_LINES - removed.length);
  return { ...d, removed, added, after: undefined, hidden: total - removed.length - added.length };
}

function readOrUndefined(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}
