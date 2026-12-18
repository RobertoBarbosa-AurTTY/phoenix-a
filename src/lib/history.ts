/**
 * The ctrl+h panel: today's requests of every AI, in time order, with where each one worked.
 *
 * Same sources as the ctrl+d panel (lib/dashboard.ts):
 * - usage.jsonl: the Phoenix tabs; "where" is the tab name.
 * - ~/.cache/deepseek/usage.jsonl: calls of the DeepSeek MCP; "where" is the project of the
 *   delegation (delegations.jsonl, same id) and the file named in the request.
 */
import { type DelegationEvent, readDelegations } from "./delegations.js";
import { type McpLine, readMcpUsage } from "./dashboard.js";
import type { UsageRow } from "./syncStore.js";
import { readUsage } from "./usage.js";

export interface HistoryLine {
  at: string;
  ai: string;
  where: string;
  ms: number;
  /** Input + output + cache read, as in the ctrl+d panel. */
  tokens: number;
  ok: boolean;
}

export interface HistorySummary {
  ai: string;
  requests: number;
  tokens: number;
  first: string;
  last: string;
}

export interface History {
  day: string;
  lines: HistoryLine[];
  summary: HistorySummary[];
}

const localDayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const PROVIDERS: Record<string, string> = { claude: "Claude", deepseek: "DeepSeek", free: "Free", copilot: "Copilot", grok: "Grok" };

/** "File: src/jobs/x/tomticket_tickets.ts. Change…" → "x/tomticket_tickets.ts". */
function fileOfRequest(request: string): string {
  const m = request.match(/[\w.‹›-]*(?:\/[\w.‹›-]+)*\.[a-z]{1,5}\b/i);
  return m ? m[0].split("/").slice(-2).join("/") : "";
}

/** Pure: tests feed rows directly. */
export function buildHistory(rows: UsageRow[], mcp: (McpLine & { id?: string; request?: string; ms?: number })[], delegations: DelegationEvent[] = [], now = new Date()): History {
  const day = localDayKey(now);
  const isToday = (iso: string) => localDayKey(new Date(iso)) === day;
  const projectOf = new Map<string, string>();
  for (const d of delegations) if (d.event === "created" && d.project) projectOf.set(d.id, d.project);

  const lines: HistoryLine[] = [];
  for (const r of rows) {
    if (!isToday(r.at)) continue;
    const name = PROVIDERS[r.provider] ?? r.provider;
    lines.push({ at: r.at, ai: r.model && r.model !== r.provider ? `${name} ${r.model.replace(/^deepseek-/, "")}` : name, where: `tab ${r.project}`, ms: r.duration_ms, tokens: r.tokens_in + r.tokens_out + r.cache_read, ok: r.ok });
  }
  for (const m of mcp) {
    if (!isToday(m.at)) continue;
    const ai = m.key === "paid" ? `DeepSeek ${(m.model ?? "").replace(/^deepseek-/, "")}`.trim() : `Free ${m.key}`;
    const where = [m.id ? projectOf.get(m.id) : undefined, m.request ? fileOfRequest(m.request) : ""].filter(Boolean).join(" · ") || "MCP";
    lines.push({ at: m.at, ai: `${ai} (MCP)`, where: where, ms: m.ms ?? 0, tokens: (m.tokens_in ?? 0) + (m.tokens_out ?? 0) + (m.cache_read ?? 0), ok: m.status === undefined || m.status === 200 });
  }
  lines.sort((a, b) => a.at.localeCompare(b.at));

  const perAi = new Map<string, HistorySummary>();
  for (const l of lines) {
    const ai = l.ai.split(" ")[0];
    const r = perAi.get(ai);
    if (r) {
      r.requests++;
      r.tokens += l.tokens;
      r.last = l.at;
    } else perAi.set(ai, { ai: ai, requests: 1, tokens: l.tokens, first: l.at, last: l.at });
  }
  return { day, lines: lines, summary: [...perAi.values()] };
}

/** Today's history from the files of this machine. */
export function historyToday(now = new Date()): History {
  return buildHistory(readUsage(), readMcpUsage(), readDelegations(), now);
}
