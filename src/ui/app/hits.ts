/**
 * The mouse hit map. Rows carry `action` ids on segments or on the whole row;
 * after each render the App records where those land on screen, and a click
 * looks up the action under the pointer (see `input/actions.ts`).
 */
import { type Row, fit, width as textWidth } from "../../text/segments.js";

export interface Hit {
  y: number;
  x0: number;
  x1: number;
  action: string;
  /** Set for row-level actions; a segment action on the same cell wins over it. */
  wholeRow: boolean;
}

/** Records where each clickable segment/row of `rows` lands on screen. */
export function collectHits(hits: Hit[], rows: Row[], x0: number, y0: number, w: number): void {
  rows.forEach((row, i) => {
    const y = y0 + i;
    let x = x0;
    for (const seg of fit(row.segs, w)) {
      const sw = textWidth(seg.text);
      if (seg.action) hits.push({ y, x0: x, x1: x + sw, action: seg.action, wholeRow: false });
      x += sw;
    }
    if (row.action) hits.push({ y, x0, x1: x0 + w, action: row.action, wholeRow: true });
  });
}

/** The action at (x, y): a segment action if there is one, else the row's. */
export function findHit(hits: Hit[], x: number, y: number): Hit | undefined {
  const here = hits.filter((h) => h.y === y && x >= h.x0 && x < h.x1);
  return here.find((h) => !h.wholeRow) ?? here[0];
}
