/** The ctrl+d panel: today's usage per backend and what the routing saved (lib/painel.ts). */
import type { Painel } from "../../lib/painel.js";
import { type Row, blankRow } from "../../text/segments.js";
import { boxRows, paragraph } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

const money = (v: number) => (v === 0 ? "$0" : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);
const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export function painelRows(p: Painel, ctx: OverlayContext): Row[] {
  const { t, chatOuterW } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const cols = [16, 8, 8, 10, 14] as const;
  const cell = (s: string, w: number, right = true) => (right ? s.padStart(w) : s.padEnd(w));
  const body: Row[] = [
    {
      segs: [
        { text: cell("", cols[0], false), fg: t.dim },
        { text: cell("pedidos", cols[1]), fg: t.dim },
        { text: cell("tokens", cols[2]), fg: t.dim },
        { text: cell("pago", cols[3]), fg: t.dim },
        { text: cell("se fosse API", cols[4]), fg: t.dim },
      ],
    },
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
  ];
  for (const l of p.lines) {
    body.push({
      segs: [
        { text: cell(l.label, cols[0], false), fg: t.text },
        { text: cell(String(l.calls), cols[1]), fg: t.white },
        { text: cell(compact(l.tokens), cols[2]), fg: t.white },
        { text: cell(l.paid === null ? "plano" : money(l.paid), cols[3]), fg: l.paid ? t.yellow : t.dim },
        { text: cell(money(l.claudeEquiv), cols[4]), fg: t.dim },
      ],
    });
    if (l.quota) {
      const pct = l.quota.used / l.quota.limit;
      const barW = Math.max(10, inner - 26);
      const fill = Math.min(barW, Math.round(pct * barW));
      body.push({
        segs: [
          { text: "  cota ", fg: t.dim },
          { text: "█".repeat(fill), fg: pct >= 0.8 ? t.red : pct >= 0.6 ? t.yellow : t.green },
          { text: "░".repeat(barW - fill), fg: t.line },
          { text: ` ${l.quota.used}/${l.quota.limit}`, fg: t.text },
        ],
      });
    }
  }
  body.push(
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
    { segs: [{ text: "Pago hoje        ", fg: t.text }, { text: money(p.paidUsd), fg: t.yellow }] },
    { segs: [{ text: "Economia         ", fg: t.text }, { text: money(p.savedUsd), fg: t.green }, { text: "  (DeepSeek e free no preço do Opus)", fg: t.dim }] },
    blankRow(),
    ...paragraph(`"se fosse API": os mesmos tokens no Claude (Opus 5.5; Sonnet/Haiku quando foi esse o modelo). Só este computador. Cotas free zeram às ${p.freeReset}.`, inner, t.dim),
    blankRow(),
    ...paragraph("Qualquer tecla fecha.", inner, t.dim),
  );
  return boxRows(`consumo de hoje · ${p.day.split("-").reverse().join("/")}`, body, chatOuterW, t, boxW);
}
