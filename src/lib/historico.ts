/**
 * The ctrl+h panel: today's requests of every AI, in time order, with where each one worked.
 *
 * Same sources as the ctrl+d panel (lib/painel.ts):
 * - usage.jsonl: the Phoenix tabs; "where" is the tab name.
 * - ~/.cache/deepseek/uso.jsonl: calls of the DeepSeek MCP; "where" is the project of the
 *   delegation (delegacoes.jsonl, same id) and the file named in the request.
 */
import { type DelegacaoEvento, readDelegacoes } from "./delegacoes.js";
import { type McpLine, readMcpUsage } from "./painel.js";
import type { UsageRow } from "./syncStore.js";
import { readUsage } from "./usage.js";

export interface HistoricoLinha {
  at: string;
  ia: string;
  onde: string;
  ms: number;
  /** Input + output + cache read, as in the ctrl+d panel. */
  tokens: number;
  ok: boolean;
}

export interface HistoricoResumo {
  ia: string;
  pedidos: number;
  tokens: number;
  primeiro: string;
  ultimo: string;
}

export interface Historico {
  day: string;
  linhas: HistoricoLinha[];
  resumo: HistoricoResumo[];
}

const localDayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const PROVIDERS: Record<string, string> = { claude: "Claude", deepseek: "DeepSeek", free: "Free", copilot: "Copilot", grok: "Grok" };

/** "Arquivo: src/jobs/x/tomticket_tickets.ts. Mude…" → "x/tomticket_tickets.ts". */
function arquivoDoPedido(pedido: string): string {
  const m = pedido.match(/[\w.‹›-]*(?:\/[\w.‹›-]+)*\.[a-z]{1,5}\b/i);
  return m ? m[0].split("/").slice(-2).join("/") : "";
}

/** Pure: tests feed rows directly. */
export function buildHistorico(rows: UsageRow[], mcp: (McpLine & { id?: string; pedido?: string; ms?: number })[], delegacoes: DelegacaoEvento[] = [], now = new Date()): Historico {
  const day = localDayKey(now);
  const isToday = (iso: string) => localDayKey(new Date(iso)) === day;
  const projetoDe = new Map<string, string>();
  for (const d of delegacoes) if (d.evento === "criada" && d.projeto) projetoDe.set(d.id, d.projeto);

  const linhas: HistoricoLinha[] = [];
  for (const r of rows) {
    if (!isToday(r.at)) continue;
    const nome = PROVIDERS[r.provider] ?? r.provider;
    linhas.push({ at: r.at, ia: r.model && r.model !== r.provider ? `${nome} ${r.model.replace(/^deepseek-/, "")}` : nome, onde: `aba ${r.project}`, ms: r.duration_ms, tokens: r.tokens_in + r.tokens_out + r.cache_read, ok: r.ok });
  }
  for (const m of mcp) {
    if (!isToday(m.em)) continue;
    const ia = m.chave === "pago" ? `DeepSeek ${(m.modelo ?? "").replace(/^deepseek-/, "")}`.trim() : `Free ${m.chave}`;
    const onde = [m.id ? projetoDe.get(m.id) : undefined, m.pedido ? arquivoDoPedido(m.pedido) : ""].filter(Boolean).join(" · ") || "MCP";
    linhas.push({ at: m.em, ia: `${ia} (MCP)`, onde, ms: m.ms ?? 0, tokens: (m.tokens_in ?? 0) + (m.tokens_out ?? 0) + (m.cache_read ?? 0), ok: m.status === undefined || m.status === 200 });
  }
  linhas.sort((a, b) => a.at.localeCompare(b.at));

  const porIa = new Map<string, HistoricoResumo>();
  for (const l of linhas) {
    const ia = l.ia.split(" ")[0];
    const r = porIa.get(ia);
    if (r) {
      r.pedidos++;
      r.tokens += l.tokens;
      r.ultimo = l.at;
    } else porIa.set(ia, { ia, pedidos: 1, tokens: l.tokens, primeiro: l.at, ultimo: l.at });
  }
  return { day, linhas, resumo: [...porIa.values()] };
}

/** Today's history from the files of this machine. */
export function historicoHoje(now = new Date()): Historico {
  return buildHistorico(readUsage(), readMcpUsage(), readDelegacoes(), now);
}
