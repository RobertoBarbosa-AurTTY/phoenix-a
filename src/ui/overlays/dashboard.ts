/** The ctrl+d panel: today's usage per backend and what the routing saved (lib/dashboard.ts). */
import type { Dashboard } from "../../lib/dashboard.js";
import { type Row, blankRow } from "../../text/segments.js";
import { boxRows, paragraph } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

const money = (v: number) => (v === 0 ? "$0" : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);
const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 100)}%`);

export function dashboardRows(p: Dashboard, ctx: OverlayContext): Row[] {
  const { t, chatOuterW } = ctx;
  const boxW = Math.max(boxWidths(ctx).boxW, Math.min(100, chatOuterW - 4));
  const inner = boxW - 4;
  const cols = [20, 10, 10, 12, 16] as const;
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
  // Delegation as a table like the one above: one row per period, one column per number.
  const dcols = [12, 8, 10, 10, 8, 10, 9, 12] as const;
  const dhead = ["", "patches", "aplicados", "descart.", "acerto", "teste ok", "custo", "por aplic."];
  const plural = (n: number, s: string) => `${n} ${s}${n === 1 ? "" : "s"}`;
  body.push(
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
    { segs: [{ text: "Delegação de código", fg: t.text }, { text: "  (patches do DeepSeek)", fg: t.dim }] },
    { segs: dhead.map((h, i) => ({ text: cell(h, dcols[i], i > 0), fg: t.dim })) },
  );
  for (const [rotulo, d] of [["  hoje", p.delegacoes.hoje], ["  30 dias", p.delegacoes.dias30]] as const) {
    if (!d.total) {
      body.push({ segs: [{ text: cell(rotulo, dcols[0], false), fg: t.dim }, { text: "nenhuma delegação", fg: t.dim }] });
      continue;
    }
    body.push({
      segs: [
        { text: cell(rotulo, dcols[0], false), fg: t.text },
        { text: cell(String(d.patches), dcols[1]), fg: t.white },
        { text: cell(String(d.aplicadas), dcols[2]), fg: d.aplicadas ? t.green : t.white },
        { text: cell(String(d.descartadas), dcols[3]), fg: d.descartadas ? t.red : t.white },
        { text: cell(pct(d.acerto), dcols[4]), fg: d.acerto === null ? t.dim : d.acerto >= 0.7 ? t.green : d.acerto >= 0.4 ? t.yellow : t.red },
        { text: cell(`${d.testeVerde}/${d.patches}`, dcols[5]), fg: d.testeVerde === d.patches ? t.green : t.yellow },
        { text: cell(money(d.custo), dcols[6]), fg: t.yellow },
        { text: cell(d.custoPorAplicada === null ? "–" : money(d.custoPorAplicada), dcols[7]), fg: t.dim },
      ],
    });
    const semProva = d.aplicadas - d.aplicadasComProva;
    const avisos = [d.pendentes ? `${d.pendentes} esperando` : "", semProva ? `${plural(semProva, "aplicado")} sem prova` : "", d.vazias ? `${d.vazias} sem mudança` : "", d.falhas ? `${d.falhas} não terminou` : ""].filter(Boolean);
    if (avisos.length) body.push({ segs: [{ text: " ".repeat(dcols[0]) + "⚠ " + avisos.join(" · "), fg: t.yellow }] });
  }
  for (const n of p.delegacoes.dias30.porNivel) {
    body.push({
      segs: [
        { text: cell(`  ${n.nivel} 30d`, dcols[0], false), fg: t.dim },
        { text: cell(String(n.patches), dcols[1]), fg: t.dim },
        { text: cell(String(n.aplicadas), dcols[2]), fg: t.dim },
        { text: " ".repeat(dcols[3] + dcols[4] + dcols[5]) },
        { text: cell(money(n.custo), dcols[6]), fg: t.dim },
      ],
    });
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
