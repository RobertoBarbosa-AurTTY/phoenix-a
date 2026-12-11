import { graphemes } from "../text/segments.js";

/** A multi-line text buffer with a cursor, edited by plain functions. */
export interface Editor {
  value: string;
  cursor: number;
}

export const emptyEditor: Editor = { value: "", cursor: 0 };

export const setText = (value: string): Editor => ({ value, cursor: value.length });

export function insert(e: Editor, text: string): Editor {
  return { value: e.value.slice(0, e.cursor) + text + e.value.slice(e.cursor), cursor: e.cursor + text.length };
}

function prevBoundary(s: string, i: number): number {
  if (i <= 0) return 0;
  const parts = graphemes(s.slice(0, i));
  return i - (parts[parts.length - 1]?.length ?? 1);
}

function nextBoundary(s: string, i: number): number {
  if (i >= s.length) return s.length;
  return i + (graphemes(s.slice(i))[0]?.length ?? 1);
}

export const backspace = (e: Editor): Editor => {
  const p = prevBoundary(e.value, e.cursor);
  return { value: e.value.slice(0, p) + e.value.slice(e.cursor), cursor: p };
};

export const del = (e: Editor): Editor => {
  const n = nextBoundary(e.value, e.cursor);
  return { value: e.value.slice(0, e.cursor) + e.value.slice(n), cursor: e.cursor };
};

export const left = (e: Editor): Editor => ({ ...e, cursor: prevBoundary(e.value, e.cursor) });
export const right = (e: Editor): Editor => ({ ...e, cursor: nextBoundary(e.value, e.cursor) });

export function home(e: Editor): Editor {
  return { ...e, cursor: e.value.lastIndexOf("\n", e.cursor - 1) + 1 };
}

export function end(e: Editor): Editor {
  const i = e.value.indexOf("\n", e.cursor);
  return { ...e, cursor: i === -1 ? e.value.length : i };
}

export function deleteWord(e: Editor): Editor {
  const before = e.value.slice(0, e.cursor);
  const cut = before.replace(/\S+\s*$|\s+$/, "");
  return { value: cut + e.value.slice(e.cursor), cursor: cut.length };
}

export function killLine(e: Editor): Editor {
  const start = e.value.lastIndexOf("\n", e.cursor - 1) + 1;
  return { value: e.value.slice(0, start) + e.value.slice(e.cursor), cursor: start };
}

/** Moves the cursor one line up or down; returns undefined at the first/last line. */
export function vertical(e: Editor, dir: -1 | 1): Editor | undefined {
  const lineStart = e.value.lastIndexOf("\n", e.cursor - 1) + 1;
  const col = e.cursor - lineStart;
  if (dir < 0) {
    if (lineStart === 0) return undefined;
    const prevStart = e.value.lastIndexOf("\n", lineStart - 2) + 1;
    return { ...e, cursor: Math.min(prevStart + col, lineStart - 1) };
  }
  const nextNl = e.value.indexOf("\n", e.cursor);
  if (nextNl === -1) return undefined;
  const nextEnd = e.value.indexOf("\n", nextNl + 1);
  return { ...e, cursor: Math.min(nextNl + 1 + col, nextEnd === -1 ? e.value.length : nextEnd) };
}

/** The `@word` or `/word` being typed at the cursor, if any. */
export function activeToken(e: Editor): { kind: "@" | "/"; query: string; start: number } | undefined {
  const before = e.value.slice(0, e.cursor);
  const slash = before.match(/^\/(\S*)$/);
  if (slash) return { kind: "/", query: slash[1]!, start: 0 };
  const at = before.match(/(^|\s)@(\S*)$/);
  if (at) return { kind: "@", query: at[2]!, start: before.length - at[2]!.length - 1 };
  return undefined;
}

export function replaceToken(e: Editor, start: number, text: string): Editor {
  const rest = e.value.slice(e.cursor).replace(/^\S*/, "");
  const value = e.value.slice(0, start) + text + rest;
  return { value, cursor: start + text.length };
}
