/**
 * Usage history: one line per answer in ~/.local/state/phoenix-a/usage.jsonl
 * (model, tokens, cost, time). Sync uploads it so /gastos sees every computer;
 * without a database /gastos reads only this file.
 */
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { UsageRow } from "./syncStore.js";

export const usageFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "usage.jsonl");

export function recordUsage(row: Omit<UsageRow, "id" | "at">, file = usageFile): void {
  const full: UsageRow = { id: randomUUID(), at: new Date().toISOString(), ...row };
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(full) + "\n");
  } catch {
    // History is a convenience; never break a turn over it.
  }
}

export function readUsage(file = usageFile): UsageRow[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const rows: UsageRow[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      rows.push(JSON.parse(line));
    } catch {
      // A half-written last line is skipped.
    }
  }
  return rows;
}

export interface UsageReport {
  days: number;
  answers: number;
  /** Total of the answers that have a price (DeepSeek); plan-billed answers count as 0. */
  costUsd: number;
  byDay: { day: string; cost: number; answers: number }[];
  byModel: { model: string; provider: string; answers: number; cost: number; tokens: number; avgSeconds: number }[];
  byMachine: { machine: string; answers: number; cost: number }[];
  /** Busiest minute of the free model (SandBase allows 30 requests per minute). */
  freePeakPerMinute: number;
  errors: number;
}

const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
};

/** Sums the rows of the last `days` days. Pure: tests feed it rows directly. */
export function summarize(rows: UsageRow[], days: number, now = new Date()): UsageReport {
  const since = new Date(now);
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - (days - 1));
  const recent = rows.filter((r) => new Date(r.at) >= since && new Date(r.at) <= now);

  const byDay = new Map<string, { cost: number; answers: number }>();
  for (let i = 0; i < days; i++) {
    const d = new Date(since);
    d.setDate(since.getDate() + i);
    byDay.set(localDay(d.toISOString()), { cost: 0, answers: 0 });
  }
  const byModel = new Map<string, { provider: string; answers: number; cost: number; tokens: number; ms: number }>();
  const byMachine = new Map<string, { answers: number; cost: number }>();
  const freeMinutes = new Map<string, number>();
  let cost = 0;
  let errors = 0;
  for (const r of recent) {
    const c = r.cost_usd ?? 0;
    cost += c;
    if (!r.ok) errors++;
    const day = byDay.get(localDay(r.at));
    if (day) {
      day.cost += c;
      day.answers++;
    }
    const m = byModel.get(r.model) ?? { provider: r.provider, answers: 0, cost: 0, tokens: 0, ms: 0 };
    m.answers++;
    m.cost += c;
    m.tokens += r.tokens_in + r.tokens_out + r.cache_read;
    m.ms += r.duration_ms;
    byModel.set(r.model, m);
    const k = byMachine.get(r.machine) ?? { answers: 0, cost: 0 };
    k.answers++;
    k.cost += c;
    byMachine.set(r.machine, k);
    if (r.provider === "free") {
      const minute = r.at.slice(0, 16);
      freeMinutes.set(minute, (freeMinutes.get(minute) ?? 0) + 1);
    }
  }
  return {
    days,
    answers: recent.length,
    costUsd: cost,
    byDay: [...byDay].map(([day, v]) => ({ day, ...v })),
    byModel: [...byModel]
      .map(([model, v]) => ({ model, provider: v.provider, answers: v.answers, cost: v.cost, tokens: v.tokens, avgSeconds: v.answers ? v.ms / v.answers / 1000 : 0 }))
      .sort((a, b) => b.answers - a.answers),
    byMachine: [...byMachine].map(([machine, v]) => ({ machine, ...v })).sort((a, b) => b.answers - a.answers),
    freePeakPerMinute: Math.max(0, ...freeMinutes.values()),
    errors,
  };
}

const money = (v: number) => (v === 0 ? "$0" : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);
const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/** The /gastos message, in the chat's Markdown (tables and a ```chart block). */
export function reportMarkdown(r: UsageReport, source: string): string {
  if (!r.answers) return `**Gastos · últimos ${r.days} dias**\n\nNenhuma resposta registrada ainda: o histórico conta a partir desta versão. Fonte: ${source}.`;
  const lines = [
    `**Gastos · últimos ${r.days} dias** · ${r.answers} respostas · ${money(r.costUsd)} pagos${r.errors ? ` · ${r.errors} com erro` : ""}`,
    "",
  ];
  const paidDays = r.byDay.filter((d) => d.cost > 0);
  lines.push("```chart", paidDays.length ? "title: gasto por dia (US$)" : "title: respostas por dia");
  for (const d of r.byDay) lines.push(`${d.day}: ${paidDays.length ? Number(d.cost.toFixed(4)) : d.answers}`);
  lines.push("```", "");
  lines.push("| modelo | respostas | tokens | tempo médio | custo |", "|---|---:|---:|---:|---:|");
  for (const m of r.byModel) lines.push(`| ${m.model} | ${m.answers} | ${compact(m.tokens)} | ${m.avgSeconds.toFixed(1)} s | ${m.provider === "deepseek" ? money(m.cost) : m.provider === "free" ? "grátis" : "plano"} |`);
  if (r.byMachine.length > 1 || r.byMachine[0]?.machine) {
    lines.push("", "| computador | respostas | custo |", "|---|---:|---:|");
    for (const k of r.byMachine) lines.push(`| ${k.machine} | ${k.answers} | ${money(k.cost)} |`);
  }
  if (r.freePeakPerMinute) {
    const pct = Math.round((r.freePeakPerMinute / 30) * 100);
    lines.push("", `${pct >= 80 ? "> [!WARNING]" : "> [!NOTE]"}`, `> Free (SandBase): pico de ${r.freePeakPerMinute} pedido${r.freePeakPerMinute === 1 ? "" : "s"} num minuto, ${pct}% do limite de 30/min.`);
  }
  lines.push("", `Claude, Grok e Copilot são cobrados pelo plano e aparecem como "plano". Fonte: ${source}.`);
  return lines.join("\n");
}
