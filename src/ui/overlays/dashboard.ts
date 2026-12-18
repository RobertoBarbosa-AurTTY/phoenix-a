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
        { text: cell("requests", cols[1]), fg: t.dim },
        { text: cell("tokens", cols[2]), fg: t.dim },
        { text: cell("paid", cols[3]), fg: t.dim },
        { text: cell("if it were API", cols[4]), fg: t.dim },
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
        { text: cell(l.paid === null ? "plan" : money(l.paid), cols[3]), fg: l.paid ? t.yellow : t.dim },
        { text: cell(money(l.claudeEquiv), cols[4]), fg: t.dim },
      ],
    });
    if (l.quota) {
      const pct = l.quota.used / l.quota.limit;
      const barW = Math.max(10, inner - 26);
      const fill = Math.min(barW, Math.round(pct * barW));
      body.push({
        segs: [
          { text: " quota ", fg: t.dim },
          { text: "█".repeat(fill), fg: pct >= 0.8 ? t.red : pct >= 0.6 ? t.yellow : t.green },
          { text: "░".repeat(barW - fill), fg: t.line },
          { text: ` ${l.quota.used}/${l.quota.limit}`, fg: t.text },
        ],
      });
    }
  }
  // Delegation as a table like the one above: one row per period, one column per number.
  const dcols = [12, 8, 10, 11, 10, 10, 9, 12] as const;
  const dhead = ["", "patches", "applied", "discarded", "hit rate", "tests ok", "cost", "per apply"];
  body.push(
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
    { segs: [{ text: "Code delegation", fg: t.text }, { text: "  (DeepSeek patches)", fg: t.dim }] },
    { segs: dhead.map((h, i) => ({ text: cell(h, dcols[i], i > 0), fg: t.dim })) },
  );
  for (const [label, d] of [["  today", p.delegations.today], ["  30 days", p.delegations.last30Days]] as const) {
    if (!d.total) {
      body.push({ segs: [{ text: cell(label, dcols[0], false), fg: t.dim }, { text: "no delegations", fg: t.dim }] });
      continue;
    }
    body.push({
      segs: [
        { text: cell(label, dcols[0], false), fg: t.text },
        { text: cell(String(d.patches), dcols[1]), fg: t.white },
        { text: cell(String(d.applied), dcols[2]), fg: d.applied ? t.green : t.white },
        { text: cell(String(d.discarded), dcols[3]), fg: d.discarded ? t.red : t.white },
        { text: cell(pct(d.hitRate), dcols[4]), fg: d.hitRate === null ? t.dim : d.hitRate >= 0.7 ? t.green : d.hitRate >= 0.4 ? t.yellow : t.red },
        { text: cell(`${d.testPassed}/${d.patches}`, dcols[5]), fg: d.testPassed === d.patches ? t.green : t.yellow },
        { text: cell(money(d.cost), dcols[6]), fg: t.yellow },
        { text: cell(d.costPerApplied === null ? "–" : money(d.costPerApplied), dcols[7]), fg: t.dim },
      ],
    });
    const unproven = d.applied - d.appliedWithProof;
    const warnings = [d.pending ? `${d.pending} waiting` : "", unproven ? `${unproven} applied without proof` : "", d.empty ? `${d.empty} with no change` : "", d.failed ? `${d.failed} didn't finish` : ""].filter(Boolean);
    if (warnings.length) body.push({ segs: [{ text: " ".repeat(dcols[0]) + "⚠ " + warnings.join(" · "), fg: t.yellow }] });
  }
  for (const n of p.delegations.last30Days.byLevel) {
    body.push({
      segs: [
        { text: cell(`  ${n.level} 30d`, dcols[0], false), fg: t.dim },
        { text: cell(String(n.patches), dcols[1]), fg: t.dim },
        { text: cell(String(n.applied), dcols[2]), fg: t.dim },
        { text: " ".repeat(dcols[3] + dcols[4] + dcols[5]) },
        { text: cell(money(n.cost), dcols[6]), fg: t.dim },
      ],
    });
  }
  body.push(
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
    { segs: [{ text: "Paid today       ", fg: t.text }, { text: money(p.paidUsd), fg: t.yellow }] },
    { segs: [{ text: "Saved            ", fg: t.text }, { text: money(p.savedUsd), fg: t.green }, { text: "  (DeepSeek and free at Opus prices)", fg: t.dim }] },
    blankRow(),
    ...paragraph(`"if it were API": the same tokens on Claude (Opus 5.5; Sonnet/Haiku when that was the model). This computer only. Free quotas reset at ${p.freeReset}.`, inner, t.dim),
    blankRow(),
    ...paragraph("Any key closes.", inner, t.dim),
  );
  return boxRows(`today's usage · ${p.day.split("-").reverse().join("/")}`, body, chatOuterW, t, boxW);
}
