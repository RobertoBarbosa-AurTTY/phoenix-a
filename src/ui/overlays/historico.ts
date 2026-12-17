/** The ctrl+h panel: today's requests of every AI, newest last (lib/historico.ts). */
import type { Historico } from "../../lib/historico.js";
import { type Row, blankRow } from "../../text/segments.js";
import { boxRows } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

const hora = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const dur = (ms: number) => (ms <= 0 ? "" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`);
const compact = (n: number) => (n <= 0 ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
const cut = (s: string, w: number) => (s.length > w ? s.slice(0, w - 1) + "…" : s.padEnd(w));

/**
 * How many request lines fit on screen. Besides them the overlay takes 3 blank rows above it
 * (screen.ts), 2 of border, 2 of header, 2 for the "mais antigos/novos" markers and the tail
 * (rule, one row per AI, blank, hint).
 */
export const historicoRoom = (h: Historico, chatH: number) => Math.max(3, chatH - 3 - 2 - 2 - 2 - (h.resumo.length + 3));

/** The largest scroll (lines hidden below the newest one). */
export const historicoMaxScroll = (h: Historico, chatH: number) => Math.max(0, h.linhas.length - historicoRoom(h, chatH));

/** `scroll` = how many of the newest lines are hidden below (0 shows the newest). */
export function historicoRows(h: Historico, scroll: number, ctx: OverlayContext): Row[] {
  const { t, chatOuterW, chatH } = ctx;
  const boxW = Math.max(boxWidths(ctx).boxW, Math.min(100, chatOuterW - 4));
  const inner = boxW - 4;
  const iaW = 22;
  const durW = 7;
  const tokW = 8;
  const ondeW = Math.max(10, inner - 6 - iaW - tokW - durW - 2);
  const head: Row[] = [
    {
      segs: [
        { text: "hora  ", fg: t.dim },
        { text: cut("IA", iaW), fg: t.dim },
        { text: cut("onde", ondeW), fg: t.dim },
        { text: "tokens".padStart(tokW), fg: t.dim },
        { text: "duração".padStart(durW + 2), fg: t.dim },
      ],
    },
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
  ];
  const tail: Row[] = [{ segs: [{ text: "─".repeat(inner), fg: t.line }] }];
  for (const r of h.resumo) {
    tail.push({
      segs: [
        { text: cut(r.ia, 10), fg: t.text },
        { text: `${hora(r.primeiro)}–${hora(r.ultimo)}`, fg: t.white },
        { text: `  ${r.pedidos} pedido${r.pedidos === 1 ? "" : "s"}`, fg: t.dim },
        { text: r.tokens ? ` · ${compact(r.tokens)} tokens` : "", fg: t.dim },
      ],
    });
  }
  tail.push(blankRow(), { segs: [{ text: cut("↑↓ pgup pgdn rolar · home início · end fim · outra tecla fecha", inner), fg: t.dim }] });

  const room = historicoRoom(h, chatH);
  const end = h.linhas.length - Math.min(scroll, historicoMaxScroll(h, chatH));
  const start = Math.max(0, end - room);
  const linhas = h.linhas.slice(start, end);
  const body: Row[] = [...head];
  body.push({ segs: [{ text: start ? `↑ ${start} mais antigos` : "", fg: t.dim }] });
  if (!h.linhas.length) body.push({ segs: [{ text: "nenhum pedido hoje", fg: t.dim }] });
  for (const l of linhas) {
    body.push({
      segs: [
        { text: `${hora(l.at)} `, fg: t.white },
        { text: ` ${cut(l.ia, iaW - 1)}`, fg: l.ok ? t.text : t.red },
        { text: cut(l.onde, ondeW), fg: t.dim },
        { text: compact(l.tokens).padStart(tokW), fg: t.white },
        { text: dur(l.ms).padStart(durW + 2), fg: t.dim },
      ],
    });
  }
  body.push({ segs: [{ text: end < h.linhas.length ? `↓ ${h.linhas.length - end} mais novos` : "", fg: t.dim }] });
  return boxRows(`histórico de hoje · ${h.day.split("-").reverse().join("/")}`, [...body, ...tail], chatOuterW, t, boxW);
}
