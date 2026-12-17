/**
 * The ctrl+d panel: what each backend used today and how much the routing saved.
 *
 * Sources (this machine only):
 * - usage.jsonl (lib/usage.ts): one line per answer of the Phoenix tabs (claude, deepseek, free).
 * - ~/.cache/deepseek/uso.jsonl (mcp/deepseek.ts): one line per call of the MCP, keys A/B (free)
 *   and "pago" (delegar_codigo). Older lines have no tokens; they count as calls only.
 * - free-quota.json (lib/freeQuota.ts): requests of the `free` tabs on key A, per UTC day.
 * - ~/.cache/deepseek/delegacoes.jsonl (lib/delegations.ts): the lifecycle of each delegar_codigo patch.
 *
 * "Economia" prices the DeepSeek and free tokens as if Claude Opus 5.5 had done the work
 * through the API, minus what DeepSeek really charged. Claude itself is billed by the plan;
 * its API-equivalent price is shown only for comparison.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type DelegationEvent, type DelegationSummary, readDelegations, summarizeDelegations } from "./delegations.js";
import { FREE_DAILY_LIMIT, freeQuota, freeResetLabel, utcDay } from "./freeQuota.js";
import { readUsage } from "./usage.js";
import type { UsageRow } from "./syncStore.js";

export const mcpUsageFile = join(homedir(), ".cache", "deepseek", "uso.jsonl");

/** Claude API prices in USD per million tokens (input, output, cache read). */
const CLAUDE_PRICES = {
  opus: { in: 4, out: 20, hit: 0.2 },
  sonnet: { in: 2, out: 10, hit: 0.1 },
  haiku: { in: 0.1, out: 0.5, hit: 0.01 },
} as const;

/** Unknown or orchestrator models are priced as Opus, the model that would do the work. */
const claudePrice = (model: string) => (/sonnet/i.test(model) ? CLAUDE_PRICES.sonnet : /haiku/i.test(model) ? CLAUDE_PRICES.haiku : CLAUDE_PRICES.opus);

interface Tokens {
  in: number;
  out: number;
  hit: number;
}

const claudeCost = (t: Tokens, model = "opus") => {
  const p = claudePrice(model);
  return (t.in * p.in + t.out * p.out + t.hit * p.hit) / 1e6;
};

export interface McpLine {
  em: string;
  chave: "A" | "B" | "pago";
  status?: number;
  modelo?: string;
  tokens_in?: number;
  tokens_out?: number;
  cache_read?: number;
  custo?: number;
}

export interface DashboardLine {
  label: string;
  /** Answers (tabs) plus calls (MCP). */
  calls: number;
  tokens: number;
  /** What was really paid, in USD (0 for free; null for the plan). */
  paid: number | null;
  /** The same tokens priced on the Claude API. */
  claudeEquiv: number;
  /** For the free keys: requests of the UTC day against the daily cap. */
  quota?: { used: number; limit: number };
}

export interface Dashboard {
  day: string;
  lines: DashboardLine[];
  paidUsd: number;
  /** DeepSeek + free priced as Claude Opus, minus what DeepSeek charged. */
  savedUsd: number;
  freeReset: string;
  /** Scorecard of delegar_codigo: today and the last 30 days (a single day is too small a sample). */
  delegacoes: { hoje: DelegationSummary; dias30: DelegationSummary };
}

export function readMcpUsage(file = mcpUsageFile): McpLine[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: McpLine[] = [];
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

const localDayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Pure: tests feed rows directly. `freeTabsUtc` is the key-A count of the free tabs for the UTC day. */
export function buildDashboard(rows: UsageRow[], mcp: McpLine[], freeTabsUtc: number, now = new Date(), delegacoes: DelegationEvent[] = []): Dashboard {
  const today = localDayKey(now);
  const todayUtc = utcDay(now);
  const isToday = (iso: string) => localDayKey(new Date(iso)) === today;

  const blank = (label: string, paid: number | null): DashboardLine => ({ label, calls: 0, tokens: 0, paid, claudeEquiv: 0 });
  const claude = blank("Claude (plano)", null);
  const deepseek = blank("DeepSeek pago", 0);
  const freeA = blank("Free A", 0);
  const freeB = blank("Free B", 0);

  for (const r of rows) {
    if (!isToday(r.at)) continue;
    const t = { in: r.tokens_in, out: r.tokens_out, hit: r.cache_read };
    const line = r.provider === "claude" ? claude : r.provider === "deepseek" ? deepseek : r.provider === "free" ? freeA : undefined;
    if (!line) continue; // retired backends (copilot, grok)
    line.calls++;
    line.tokens += t.in + t.out + t.hit;
    line.claudeEquiv += claudeCost(t, r.provider === "claude" ? r.model : "opus");
    if (r.provider === "deepseek") deepseek.paid! += r.cost_usd ?? 0;
  }

  let mcpA = 0;
  let mcpB = 0;
  for (const m of mcp) {
    if (m.chave === "A" && m.em.startsWith(todayUtc)) mcpA++;
    if (m.chave === "B" && m.em.startsWith(todayUtc)) mcpB++;
    if (!isToday(m.em)) continue;
    const line = m.chave === "pago" ? deepseek : m.chave === "A" ? freeA : m.chave === "B" ? freeB : undefined;
    if (!line) continue;
    const t = { in: m.tokens_in ?? 0, out: m.tokens_out ?? 0, hit: m.cache_read ?? 0 };
    line.calls++;
    line.tokens += t.in + t.out + t.hit;
    line.claudeEquiv += claudeCost(t);
    if (m.chave === "pago") deepseek.paid! += m.custo ?? 0;
  }
  freeA.quota = { used: freeTabsUtc + mcpA, limit: FREE_DAILY_LIMIT };
  freeB.quota = { used: mcpB, limit: FREE_DAILY_LIMIT };

  const paidUsd = deepseek.paid ?? 0;
  const savedUsd = deepseek.claudeEquiv + freeA.claudeEquiv + freeB.claudeEquiv - paidUsd;
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const since30 = new Date(startOfToday);
  since30.setDate(since30.getDate() - 29);
  return {
    day: today,
    lines: [claude, deepseek, freeA, freeB],
    paidUsd,
    savedUsd,
    freeReset: freeResetLabel(now),
    delegacoes: { hoje: summarizeDelegations(delegacoes, startOfToday), dias30: summarizeDelegations(delegacoes, since30) },
  };
}

/** Today's panel from the files of this machine. */
export function dashboardToday(now = new Date()): Dashboard {
  return buildDashboard(readUsage(), readMcpUsage(), freeQuota(now).total, now, readDelegations());
}
