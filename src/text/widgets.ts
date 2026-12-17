import type { Theme } from "../theme.js";
import { type Row, type Seg, segsWidth, truncateSegs, width } from "./segments.js";

/**
 * A thin bar of `cols` cells filled to `frac` (half-cell precision). The empty
 * part is drawn in `track`; without a track it is left blank (charts).
 */
export function bar(frac: number, cols: number, color: string, track?: string): Seg[] {
  const f = Math.max(0, Math.min(1, frac));
  const halves = Math.round(f * cols * 2);
  const full = Math.floor(halves / 2);
  const half = halves % 2 === 1;
  const segs: Seg[] = [];
  if (full > 0) segs.push({ text: "━".repeat(full), fg: color });
  if (half) segs.push({ text: "╸", fg: color });
  const empty = cols - full - (half ? 1 : 0);
  if (empty > 0) segs.push(track ? { text: "━".repeat(empty), fg: track } : { text: " ".repeat(empty) });
  return segs;
}

export function levelColor(frac: number, t: Theme): string {
  return frac >= 0.85 ? t.red : frac >= 0.6 ? t.yellow : t.green;
}

const spread = (left: Seg[], right: Seg[], cols: number): Seg[] => [
  ...left,
  { text: " ".repeat(Math.max(1, cols - segsWidth(left) - segsWidth(right))) },
  ...right,
];

// ------------------------------------------------------------ usage

const USAGE_LINE = /^\s*(.+?):\s*(\d{1,3}(?:\.\d+)?)%\s+used\b\s*[·•-]?\s*(.*)$/i;
const SHARE_LINE = /^(\s+)(\d{1,3}(?:\.\d+)?)%\s{2,}(.+)$/;

/** "Current session: 31% used · resets …" → a small card with a coloured bar. */
export function usageRows(line: string, cols: number, t: Theme): Row[] | undefined {
  const m = line.match(USAGE_LINE);
  if (!m) return undefined;
  const pct = Number(m[2]);
  const frac = pct / 100;
  const color = levelColor(frac, t);
  const rows: Row[] = [
    { segs: spread([{ text: m[1]!, fg: t.white, bold: true }], [{ text: `${m[2]}% usado`, fg: color, bold: true }], cols) },
    { segs: bar(frac, cols, color, t.line) },
  ];
  if (m[3]) rows.push({ segs: [{ text: m[3]!.replace(/^resets/i, "renova"), fg: t.dim }] });
  return rows;
}

/** "  63%  Start fresh when …" → mini bar + text. */
export function shareRow(line: string, cols: number, t: Theme): Row | undefined {
  const m = line.match(SHARE_LINE);
  if (!m) return undefined;
  const frac = Number(m[2]) / 100;
  return {
    segs: truncateSegs(
      [
        { text: m[1]! },
        ...bar(frac, 10, t.accent, t.line),
        { text: ` ${m[2]!.padStart(3)}%  `, fg: t.accent },
        { text: m[3]!, fg: t.text },
      ],
      cols,
    ),
  };
}

// --------------------------------------------------- ```progress / ```chart

interface Item {
  label: string;
  value: number;
  max?: number;
  shown: string;
}

function parseItems(lines: string[]): { title?: string; items: Item[] } {
  let title: string | undefined;
  const items: Item[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const tm = line.match(/^title\s*:\s*(.+)$/i);
    if (tm) {
      title = tm[1];
      continue;
    }
    const m = line.match(/^(.+?)\s*[:=|]\s*(-?[\d.,]+)\s*(%|\/\s*([\d.,]+))?\s*(\S.*)?$/);
    if (!m) continue;
    const value = Number(m[2]!.replace(",", "."));
    if (!Number.isFinite(value)) continue;
    const max = m[3] === "%" ? 100 : m[4] ? Number(m[4].replace(",", ".")) : undefined;
    const unit = m[3] === "%" ? "%" : m[4] ? `/${m[4]}` : m[5] ? ` ${m[5]}` : "";
    items.push({ label: m[1]!.replace(/^[-*•]\s*/, ""), value, max, shown: `${m[2]}${unit}` });
  }
  return { title, items };
}

/** ```progress: "Label: 45%" or "Label: 3/10" per line. */
export function progressBlockRows(lines: string[], cols: number, t: Theme): Row[] {
  const { title, items } = parseItems(lines);
  const rows: Row[] = [];
  if (title) rows.push({ segs: [{ text: title, fg: t.white, bold: true }] });
  const labelW = Math.min(28, Math.max(...items.map((i) => width(i.label)), 4));
  const valueW = Math.max(...items.map((i) => width(i.shown)), 3);
  const barW = Math.max(6, cols - labelW - valueW - 4);
  for (const it of items) {
    const frac = it.value / (it.max ?? 100);
    const color = frac >= 1 ? t.green : t.accent;
    rows.push({
      segs: [
        ...padTo([{ text: it.label, fg: t.text }], labelW),
        { text: "  " },
        ...bar(frac, barW, color, t.line),
        { text: "  " },
        { text: it.shown.padStart(valueW), fg: color, bold: true },
      ],
    });
  }
  return rows;
}

/** ```chart: horizontal bar chart from "Label: number" lines (optional "title: …"). */
export function chartBlockRows(lines: string[], cols: number, t: Theme): Row[] {
  const { title, items } = parseItems(lines);
  const rows: Row[] = [];
  if (title) rows.push({ segs: [{ text: title, fg: t.white, bold: true }] });
  if (items.length === 0) return rows;
  const palette = [t.accent, t.blue, t.green, t.purple, t.yellow, t.red];
  const labelW = Math.min(24, Math.max(...items.map((i) => width(i.label)), 4));
  const valueW = Math.max(...items.map((i) => width(i.shown)), 3);
  const barW = Math.max(6, cols - labelW - valueW - 4);
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1e-9);
  items.forEach((it, i) => {
    const color = palette[i % palette.length]!;
    // Lower-half blocks: thick bars that still leave a gap between rows.
    const halves = Math.max(1, Math.round((Math.abs(it.value) / max) * barW * 2));
    const segs: Seg[] = [{ text: "▄".repeat(Math.floor(halves / 2)) + (halves % 2 ? "▖" : ""), fg: color }];
    rows.push({
      segs: [
        ...padTo([{ text: it.label, fg: t.text }], labelW),
        { text: " │", fg: t.line },
        ...segs,
        { text: " " + it.shown, fg: color, bold: true },
      ],
    });
  });
  return rows;
}

function padTo(segs: Seg[], cols: number): Seg[] {
  const cut = truncateSegs(segs, cols);
  const pad = cols - segsWidth(cut);
  return pad > 0 ? [...cut, { text: " ".repeat(pad) }] : cut;
}

// ------------------------------------------------------------ tables

/** A bordered table; columns shrink (with …) to fit `cols`. */
export function boxTableRows(lines: string[], cols: number, t: Theme, cell: (text: string, header: boolean) => Seg[]): Row[] {
  const isSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
  const split = (l: string) =>
    l
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
  const data = lines.filter((l) => !isSep(l)).map(split);
  if (data.length === 0) return [];
  const n = Math.max(...data.map((r) => r.length));
  const segRows = data.map((r, ri) => Array.from({ length: n }, (_, c) => cell(r[c] ?? "", ri === 0)));
  const widths = Array.from({ length: n }, (_, c) => Math.max(1, ...segRows.map((r) => segsWidth(r[c]!))));
  const numeric = Array.from({ length: n }, (_, c) => data.slice(1).every((r) => /^[-+]?[\d.,]+\s*%?$|^$/.test(r[c] ?? "")));

  const budget = cols - (3 * n + 1);
  while (widths.reduce((a, b) => a + b, 0) > budget && Math.max(...widths) > 3) {
    const i = widths.indexOf(Math.max(...widths));
    widths[i]!--;
  }

  const line = (l: string, m: string, r: string): Row => ({
    segs: [{ text: l + widths.map((w) => "─".repeat(w + 2)).join(m) + r, fg: t.line }],
  });
  const rowOf = (cells: Seg[][], header: boolean): Row => {
    const segs: Seg[] = [{ text: "│", fg: t.line }];
    cells.forEach((c, i) => {
      const w = widths[i]!;
      const cut = truncateSegs(c, w);
      const pad = " ".repeat(Math.max(0, w - segsWidth(cut)));
      const right = numeric[i] && !header;
      segs.push({ text: " " }, ...(right ? [{ text: pad }, ...cut] : [...cut, { text: pad }]), { text: " " }, { text: "│", fg: t.line });
    });
    return { segs };
  };

  const rows: Row[] = [line("╭", "┬", "╮"), rowOf(segRows[0]!, true)];
  if (segRows.length > 1) rows.push(line("├", "┼", "┤"));
  for (const r of segRows.slice(1)) rows.push(rowOf(r, false));
  rows.push(line("╰", "┴", "╯"));
  return rows;
}

// ------------------------------------------------------------ callouts

export const CALLOUTS: Record<string, { icon: string; label: string; color: (t: Theme) => string }> = {
  NOTE: { icon: "ℹ", label: "Note", color: (t) => t.blue },
  TIP: { icon: "✦", label: "Dica", color: (t) => t.green },
  IMPORTANT: { icon: "◆", label: "Importante", color: (t) => t.purple },
  WARNING: { icon: "⚠", label: "Atenção", color: (t) => t.yellow },
  CAUTION: { icon: "✗", label: "Cuidado", color: (t) => t.red },
};
