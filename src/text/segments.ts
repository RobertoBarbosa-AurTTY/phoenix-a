import stringWidth from "string-width";

/** A run of text with one style. */
export interface Seg {
  text: string;
  fg?: string;
  bg?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** Click target id; App turns these into a hit map for the mouse. */
  action?: string;
}

/** One terminal row. `bg` fills whatever the segments leave empty. */
export interface Row {
  segs: Seg[];
  bg?: string;
  /** Click target for the whole row. */
  action?: string;
}

/** Copies a row's background onto its segments, so it survives being nested in another row. */
export function withBg(r: Row): Seg[] {
  return r.bg ? r.segs.map((s) => (s.bg ? s : { ...s, bg: r.bg })) : r.segs;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export const width = (s: string): number => stringWidth(s);

export const segsWidth = (segs: Seg[]): number =>
  segs.reduce((n, s) => n + width(s.text), 0);

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** Makes untrusted text (tool output, files) safe to print as a single styled run. */
export function sanitize(text: string): string {
  return text
    .replace(ANSI, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    // Emoji variation selectors make terminals and string-width disagree on width.
    .replace(/\uFE0F/g, "");
}

export function graphemes(s: string): string[] {
  return Array.from(segmenter.segment(s), (g) => g.segment);
}

/** Cuts segments to `max` columns, ending with an ellipsis when something was cut. */
export function truncateSegs(segs: Seg[], max: number): Seg[] {
  if (segsWidth(segs) <= max) return segs;
  const out: Seg[] = [];
  let used = 0;
  const room = Math.max(0, max - 1);
  for (const seg of segs) {
    let text = "";
    for (const g of graphemes(seg.text)) {
      const gw = width(g);
      if (used + gw > room) break;
      text += g;
      used += gw;
    }
    if (text) out.push({ ...seg, text });
    if (used >= room || text.length < seg.text.length) {
      out.push({ ...seg, text: "…" });
      return out;
    }
  }
  return out;
}

/** Truncates or pads segments to exactly `cols` columns. */
export function fit(segs: Seg[], cols: number, bg?: string): Seg[] {
  const cut = truncateSegs(segs, cols);
  const pad = cols - segsWidth(cut);
  return pad > 0 ? [...cut, { text: " ".repeat(pad), bg }] : cut;
}

/** Word-wraps styled segments into lines of at most `cols` columns. */
export function wrapSegs(segs: Seg[], cols: number): Seg[][] {
  const lines: Seg[][] = [];
  let line: Seg[] = [];
  let used = 0;
  const limit = Math.max(1, cols);

  const push = () => {
    lines.push(line);
    line = [];
    used = 0;
  };
  const append = (seg: Seg, text: string) => {
    const last = line[line.length - 1];
    if (last && sameStyle(last, seg)) last.text += text;
    else line.push({ ...seg, text });
    used += width(text);
  };

  for (const seg of segs) {
    for (const token of seg.text.split(/(\n| +)/)) {
      if (token === "") continue;
      if (token === "\n") {
        push();
        continue;
      }
      const tw = width(token);
      if (token.startsWith(" ")) {
        if (used === 0 && lines.length > 0) continue;
        if (used + tw <= limit) append(seg, token);
        else push();
        continue;
      }
      if (tw > limit) {
        for (const g of graphemes(token)) {
          if (used + width(g) > limit) push();
          append(seg, g);
        }
        continue;
      }
      if (used + tw > limit) push();
      append(seg, token);
    }
  }
  if (line.length > 0 || lines.length === 0) push();
  return lines.map(trimEnd);
}

function trimEnd(line: Seg[]): Seg[] {
  const out = line.map((s) => ({ ...s }));
  while (out.length > 0) {
    const last = out[out.length - 1]!;
    const trimmed = last.text.replace(/ +$/, "");
    if (trimmed) {
      last.text = trimmed;
      break;
    }
    out.pop();
  }
  return out;
}

function sameStyle(a: Seg, b: Seg): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.strike === b.strike &&
    a.action === b.action
  );
}

/** Wraps segments and returns rows, prefixing the first line with `first` and the rest with `rest`. */
export function wrapRows(
  segs: Seg[],
  cols: number,
  opts: { first?: Seg[]; rest?: Seg[]; bg?: string } = {},
): Row[] {
  const first = opts.first ?? [];
  const rest = opts.rest ?? [{ text: " ".repeat(segsWidth(first)) }];
  const indent = Math.max(segsWidth(first), segsWidth(rest));
  return wrapSegs(segs, cols - indent).map((line, i) => ({
    segs: [...(i === 0 ? first : rest), ...line],
    bg: opts.bg,
  }));
}

export const blankRow = (bg?: string): Row => ({ segs: [], bg });

export function compactNumber(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}
