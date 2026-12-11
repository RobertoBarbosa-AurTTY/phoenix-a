import { type Seg, graphemes, width } from "../text/segments.js";

/** A point in the chat: row in the full chat layout, column on screen inside the chat pane. */
export interface Point {
  row: number;
  col: number;
}

export interface Selection {
  a: Point;
  b: Point;
}

/** The selection with `a` before `b`. */
export function ordered(s: Selection): Selection {
  const { a, b } = s;
  return a.row < b.row || (a.row === b.row && a.col <= b.col) ? s : { a: b, b: a };
}

/** Columns [from, to) of `row` covered by the selection, or undefined when the row is outside it. */
export function selectedCols(s: Selection, row: number): [number, number] | undefined {
  const { a, b } = ordered(s);
  if (row < a.row || row > b.row) return undefined;
  return [row === a.row ? a.col : 0, row === b.row ? b.col + 1 : Infinity];
}

/** Repaints columns [from, to) of a row with the selection colours. */
export function highlightSegs(segs: Seg[], from: number, to: number, bg: string, fg: string): Seg[] {
  const out: Seg[] = [];
  let col = 0;
  for (const seg of segs) {
    let cur: Seg | undefined;
    for (const g of graphemes(seg.text)) {
      const inside = col >= from && col < to;
      const style = inside ? { ...seg, bg, fg } : seg;
      if (cur && cur.bg === style.bg && cur.fg === style.fg) cur.text += g;
      else {
        cur = { ...style, text: g };
        out.push(cur);
      }
      col += width(g);
    }
  }
  return out;
}

/** Text of columns [from, to) of a row. */
function colsText(segs: Seg[], from: number, to: number): string {
  let col = 0;
  let text = "";
  for (const seg of segs) {
    for (const g of graphemes(seg.text)) {
      if (col >= from && col < to) text += g;
      col += width(g);
    }
  }
  return text;
}

/** Plain text of the selection; bubble borders (▗▄▖ ▝▀▘) are left out. */
export function selectionText(s: Selection, rowSegs: (row: number) => Seg[] | undefined): string {
  const { a, b } = ordered(s);
  const lines: string[] = [];
  for (let row = a.row; row <= b.row; row++) {
    const segs = rowSegs(row);
    const cols = selectedCols(s, row);
    if (!segs || !cols) continue;
    const line = colsText(segs, cols[0], cols[1]);
    if (/^[\s▗▄▖▝▀▘]+$/.test(line) && /[▗▄▖▝▀▘]/.test(line)) continue;
    lines.push(line.trimEnd());
  }
  // Rows after the first start at the pane edge: drop the margin and bubble padding they share.
  const rest = lines.slice(1).filter((l) => l.trim());
  const indent = rest.length ? Math.min(...rest.map((l) => l.length - l.trimStart().length)) : 0;
  return lines
    .map((l, i) => (i === 0 ? l.trimStart() : l.slice(indent)))
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}
