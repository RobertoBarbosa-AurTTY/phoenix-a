/**
 * Per-call trace: what was asked, which model answered, what it cost, how long it took, how it ended.
 *
 * Two sources, merged by /rastro:
 * - ~/.local/state/phoenix-a/trace.jsonl: one line per answer of the Phoenix tabs (written here).
 * - ~/.cache/deepseek/uso.jsonl: the calls the orchestrator made through the deepseek MCP
 *   (mcp/deepseek.ts); only lines that carry a `pedido` have something to show.
 *
 * Prompts and answers are masked (LGPD) before they are written, whatever the /filtro setting is,
 * and cut short: the trace says what happened, it is not a copy of the conversation.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { mcpUsageFile, readMcpUsage, type McpLine } from "./dashboard.js";
import { redact } from "./redact.js";

export const traceFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "trace.jsonl");

/** How much of the prompt and of the answer is kept. */
export const TRACE_TEXT = 300;

export interface TraceRow {
  at: string;
  /** Where it happened: a Phoenix tab ("tab") or a call from the orchestrator through the MCP ("mcp"). */
  origin: "tab" | "mcp";
  project: string;
  model: string;
  provider: string;
  prompt: string;
  /** The start of the answer, or the error text. */
  answer: string;
  tokens_in: number;
  tokens_out: number;
  cache_read: number;
  /** null when the backend bills by plan and gives no price. */
  cost_usd: number | null;
  duration_ms: number;
  ok: boolean;
  /** Tool calls the answer made (tabs only). */
  tools?: number;
}

const clip = (text: string, cwd: string) => {
  const masked = redact(text.replace(/\s+/g, " ").trim(), cwd).text;
  return masked.length > TRACE_TEXT ? `${masked.slice(0, TRACE_TEXT - 1)}…` : masked;
};

export function recordTrace(row: Omit<TraceRow, "at" | "origin" | "prompt" | "answer"> & { prompt: string; answer: string; cwd: string }, file = traceFile): void {
  const { cwd, prompt, answer, ...rest } = row;
  const full: TraceRow = { at: new Date().toISOString(), origin: "tab", ...rest, prompt: clip(prompt, cwd), answer: clip(answer, cwd) };
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, JSON.stringify(full) + "\n");
  } catch {
    // The trace is a convenience; never break a turn over it.
  }
}

export function readTrace(file = traceFile): TraceRow[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: TraceRow[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // A half-written last line is skipped.
    }
  }
  return out;
}

/** An MCP line as a trace row; lines from before the trace existed (no `pedido`) are dropped. */
export function mcpToTrace(m: McpLine & { pedido?: string; ms?: number }): TraceRow | undefined {
  if (!m.pedido) return undefined;
  const status = m.status ?? 200;
  return {
    at: m.em,
    origin: "mcp",
    project: "",
    model: m.modelo ?? "deepseek",
    provider: m.chave === "pago" ? "deepseek" : "free",
    prompt: m.pedido.replace(/\s+/g, " ").trim(),
    answer: status === 200 ? "" : `erro HTTP ${status}`,
    tokens_in: m.tokens_in ?? 0,
    tokens_out: m.tokens_out ?? 0,
    cache_read: m.cache_read ?? 0,
    cost_usd: m.chave === "pago" ? (m.custo ?? 0) : 0,
    duration_ms: m.ms ?? 0,
    ok: status === 200,
  };
}

/** The last `limit` calls of both sources, newest first. Pure: tests feed rows directly. */
export function lastCalls(tabs: TraceRow[], mcp: (McpLine & { pedido?: string; ms?: number })[], limit: number): TraceRow[] {
  const rows = [...tabs, ...mcp.map(mcpToTrace).filter((r): r is TraceRow => !!r)];
  return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

export const readLastCalls = (limit: number) => lastCalls(readTrace(), readMcpUsage(mcpUsageFile), limit);

const money = (v: number | null) => (v === null ? "plano" : v === 0 ? "grátis" : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`);
const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
const hora = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const cell = (t: string, n = 70) => {
  const one = t.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one || "–";
};

/** The /rastro message, in the chat's Markdown. */
export function traceMarkdown(rows: TraceRow[], limit: number): string {
  if (!rows.length) return "**Rastro**\n\nNenhuma chamada registrada ainda: o rastro conta a partir desta versão.";
  const lines = [
    `**Rastro · últimas ${rows.length} chamada${rows.length === 1 ? "" : "s"}**`,
    "",
    "| quando | origem | modelo | tokens | custo | tempo | resultado | pedido |",
    "|---|---|---|---:|---:|---:|---|---|",
  ];
  for (const r of rows) {
    const origem = r.origin === "mcp" ? "MCP" : r.project || "aba";
    const tokens = compact(r.tokens_in + r.tokens_out + r.cache_read);
    const tempo = r.duration_ms ? `${(r.duration_ms / 1000).toFixed(1)} s` : "–";
    const res = r.ok ? `✓${r.tools ? ` ${r.tools} ferr.` : ""}` : `✗ ${cell(r.answer, 40)}`;
    lines.push(`| ${hora(r.at)} | ${cell(origem, 18)} | ${cell(r.model, 24)} | ${tokens} | ${money(r.cost_usd)} | ${tempo} | ${res} | ${cell(r.prompt)} |`);
  }
  const falhas = rows.filter((r) => !r.ok).length;
  const pago = rows.reduce((n, r) => n + (r.cost_usd ?? 0), 0);
  lines.push("", `${rows.length} chamadas · ${falhas} com erro · ${money(pago)} pagos fora do plano. Pedidos mascarados (LGPD) e cortados em ${TRACE_TEXT} caracteres. Mais: /rastro ${Math.min(limit * 2, 100)}.`);
  return lines.join("\n");
}
