/** The ctrl+h panel: today's requests of every AI, newest last (lib/history.ts). */
import type { History } from "../../lib/history.js";
import { type Row, blankRow } from "../../text/segments.js";
import { boxRows } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

const clock = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const dur = (ms: number) => (ms <= 0 ? "" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`);
const compact = (n: number) => (n <= 0 ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const cut = (s: string, w: number) => (s.length > w ? s.slice(0, w - 1) + "…" : s.padEnd(w));

/**
 * How many request lines fit on screen. Besides them the overlay takes 3 blank rows above it
 * (screen.ts), 2 of border, 2 of header, 2 for the "older/newer" markers and the tail
 * (rule, one row per AI, blank, hint).
 */
export const historyRoom = (h: History, chatH: number) => Math.max(3, chatH - 3 - 2 - 2 - 2 - (h.summary.length + 3));

/** The largest scroll (lines hidden below the newest one). */
export const historyMaxScroll = (h: History, chatH: number) => Math.max(0, h.lines.length - historyRoom(h, chatH));

/** `scroll` = how many of the newest lines are hidden below (0 shows the newest). */
export function historyRows(h: History, scroll: number, ctx: OverlayContext): Row[] {
  const { t, chatOuterW, chatH } = ctx;
  const boxW = Math.max(boxWidths(ctx).boxW, Math.min(100, chatOuterW - 4));
  const inner = boxW - 4;
  const aiW = 22;
  const durW = 7;
  const tokW = 8;
  const whereW = Math.max(10, inner - 6 - aiW - tokW - durW - 2);
  const head: Row[] = [
    {
      segs: [
        { text: "time  ", fg: t.dim },
        { text: cut("AI", aiW), fg: t.dim },
        { text: cut("where", whereW), fg: t.dim },
        { text: "tokens".padStart(tokW), fg: t.dim },
        { text: "duration".padStart(durW + 2), fg: t.dim },
      ],
    },
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
  ];
  const tail: Row[] = [{ segs: [{ text: "─".repeat(inner), fg: t.line }] }];
  for (const r of h.summary) {
    tail.push({
      segs: [
        { text: cut(r.ai, 10), fg: t.text },
        { text: `${clock(r.first)}–${clock(r.last)}`, fg: t.white },
        { text: `  ${r.requests} request${r.requests === 1 ? "" : "s"}`, fg: t.dim },
        { text: r.tokens ? ` · ${compact(r.tokens)} tokens` : "", fg: t.dim },
      ],
    });
  }
  tail.push(blankRow(), { segs: [{ text: cut("↑↓ pgup pgdn scroll · home first · end last · other key closes", inner), fg: t.dim }] });

  const room = historyRoom(h, chatH);
  const end = h.lines.length - Math.min(scroll, historyMaxScroll(h, chatH));
  const start = Math.max(0, end - room);
  const shown = h.lines.slice(start, end);
  const body: Row[] = [...head];
  body.push({ segs: [{ text: start ? `↑ ${start} older` : "", fg: t.dim }] });
  if (!h.lines.length) body.push({ segs: [{ text: "no requests today", fg: t.dim }] });
  for (const l of shown) {
    body.push({
      segs: [
        { text: `${clock(l.at)} `, fg: t.white },
        { text: ` ${cut(l.ai, aiW - 1)}`, fg: l.ok ? t.text : t.red },
        { text: cut(l.where, whereW), fg: t.dim },
        { text: compact(l.tokens).padStart(tokW), fg: t.white },
        { text: dur(l.ms).padStart(durW + 2), fg: t.dim },
      ],
    });
  }
  body.push({ segs: [{ text: end < h.lines.length ? `↓ ${h.lines.length - end} newer` : "", fg: t.dim }] });
  return boxRows(`today's history · ${h.day.split("-").reverse().join("/")}`, [...body, ...tail], chatOuterW, t, boxW);
}
