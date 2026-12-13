/**
 * Text-editing keys, shared by the main input, the prompt overlay and the code
 * editors. Pure: they take an editor state and a key and return the next state
 * (or undefined when the key is not an editing key).
 */
import * as ed from "../editor.js";
import type { InkKey } from "./types.js";

/** F1 in its many terminal spellings; Ink's useInput does not expose it. */
export const F1 = /^\x1b(OP|\[11~|\[\[A|\[1?P|\[1;\d+P)$/;

/** Line-editing keys. `multiline` enables ⇧⏎/alt+⏎/^j for new lines and ↑↓ between lines. */
export function editKey(e: ed.Editor, input: string, key: InkKey, multiline: boolean): ed.Editor | undefined {
  if (multiline && ((key.return && (key.shift || key.meta)) || (key.ctrl && input === "j"))) return ed.insert(e, "\n");
  if (key.backspace || (key.ctrl && input === "h")) return ed.backspace(e);
  if (key.delete) return ed.del(e);
  if (key.leftArrow) return ed.left(e);
  if (key.rightArrow) return ed.right(e);
  if (key.upArrow && multiline) return ed.vertical(e, -1);
  if (key.downArrow && multiline) return ed.vertical(e, 1);
  if (key.home || (key.ctrl && input === "a")) return ed.home(e);
  if (key.end || (key.ctrl && input === "e")) return ed.end(e);
  if (key.ctrl && input === "w") return ed.deleteWord(e);
  if (key.ctrl && input === "u") return ed.killLine(e);
  if (input && !key.ctrl && !key.meta && !key.return && !key.escape && !key.tab) return ed.insert(e, input);
  return undefined;
}

/** A key in the code editor: auto-indent, tab indents, ⇧tab dedents, arrows move between lines. */
export function codeKey(e: ed.Editor, input: string, key: InkKey): ed.Editor | undefined {
  if (key.return) {
    const lineStart = e.value.lastIndexOf("\n", e.cursor - 1) + 1;
    const indent = e.value.slice(lineStart).match(/^[ \t]*/)?.[0] ?? "";
    return ed.insert(e, "\n" + indent);
  }
  if (key.tab && !key.shift) return ed.insert(e, "  ");
  if (key.tab && key.shift) {
    const lineStart = e.value.lastIndexOf("\n", e.cursor - 1) + 1;
    const n = e.value.slice(lineStart, lineStart + 2).match(/^ {1,2}/)?.[0].length ?? 0;
    return n ? { value: e.value.slice(0, lineStart) + e.value.slice(lineStart + n), cursor: Math.max(lineStart, e.cursor - n) } : e;
  }
  if (key.upArrow || key.downArrow) return ed.vertical(e, key.upArrow ? -1 : 1) ?? e;
  return editKey(e, input, key, true);
}

/** Moves the cursor of `c.editor` to line/column (from a click); "end" = end of that line. */
export function placeCursor<C extends { editor: ed.Editor }>(c: C, line: number, col: number | "end"): C {
  const lines = c.editor.value.split("\n");
  const l = Math.max(0, Math.min(lines.length - 1, line));
  const len = lines[l]!.length;
  const start = lines.slice(0, l).reduce((n, s) => n + s.length + 1, 0);
  return { ...c, editor: { ...c.editor, cursor: start + (col === "end" ? len : Math.max(0, Math.min(len, col))) } };
}

/** Pasted or clipboard text with Windows/old-Mac line endings normalized. */
export const normalizeNewlines = (text: string): string => text.replace(/\r\n?/g, "\n");
