/**
 * Delegation scorecard: did the work handed to DeepSeek (mcp/deepseek.ts, delegar_codigo) pay off?
 *
 * Source: ~/.cache/deepseek/delegacoes.jsonl, one event per line, joined by `id`:
 * - criada   a patch came back (with the exit code of the test the MCP ran, when there was one);
 * - vazia    the executor changed nothing; falhou: it did not finish;
 * - aplicada / descartada   what the orchestrator decided after reviewing the diff.
 *
 * "Acerto" is the share of patches that the review let in. A patch applied without a green test
 * counts apart ("sem prova"), because that is a hit nobody verified.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const delegationsFile = join(homedir(), ".cache", "deepseek", "delegacoes.jsonl");

export interface DelegationEvent {
  em: string;
  id: string;
  evento: "criada" | "vazia" | "falhou" | "aplicada" | "descartada";
  nivel?: "flash" | "pro";
  projeto?: string;
  teste?: number;
  turnos?: number;
  custo?: number;
  arquivos?: number;
}

export interface DelegationSummary {
  /** Delegations started in the window (patch, empty or failed). */
  total: number;
  /** Patches that came back. */
  patches: number;
  /** Patches whose test, run by the MCP, exited 0. */
  testeVerde: number;
  aplicadas: number;
  /** Applied with a green test. */
  aplicadasComProva: number;
  descartadas: number;
  /** Patches still waiting for a decision. */
  pendentes: number;
  vazias: number;
  falhas: number;
  /** USD really paid to DeepSeek for these delegations (peak price). */
  custo: number;
  /** custo / aplicadas; null when nothing was applied. */
  custoPorAplicada: number | null;
  /** aplicadas / (aplicadas + descartadas): of the patches decided, how many were good; null with no decision yet. */
  acerto: number | null;
  porNivel: { nivel: "flash" | "pro"; patches: number; aplicadas: number; custo: number }[];
}

export function readDelegations(file = delegationsFile): DelegationEvent[] {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: DelegationEvent[] = [];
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

/** Pure: tests feed events directly. Counts the delegations that started at or after `since`. */
export function summarizeDelegations(events: DelegationEvent[], since: Date): DelegationSummary {
  const decisao = new Map<string, "aplicada" | "descartada">();
  for (const e of events) if (e.evento === "aplicada" || e.evento === "descartada") decisao.set(e.id, e.evento);

  const r: DelegationSummary = {
    total: 0, patches: 0, testeVerde: 0, aplicadas: 0, aplicadasComProva: 0, descartadas: 0, pendentes: 0,
    vazias: 0, falhas: 0, custo: 0, custoPorAplicada: null, acerto: null, porNivel: [],
  };
  const niveis = new Map<"flash" | "pro", { patches: number; aplicadas: number; custo: number }>();
  for (const e of events) {
    if (e.evento === "aplicada" || e.evento === "descartada" || new Date(e.em) < since) continue;
    r.total++;
    r.custo += e.custo ?? 0;
    if (e.evento === "vazia") r.vazias++;
    if (e.evento === "falhou") r.falhas++;
    if (e.evento !== "criada") continue;

    r.patches++;
    const verde = e.teste === 0;
    if (verde) r.testeVerde++;
    const d = decisao.get(e.id);
    if (d === "aplicada") {
      r.aplicadas++;
      if (verde) r.aplicadasComProva++;
    } else if (d === "descartada") r.descartadas++;
    else r.pendentes++;
    if (e.nivel) {
      const n = niveis.get(e.nivel) ?? { patches: 0, aplicadas: 0, custo: 0 };
      n.patches++;
      n.custo += e.custo ?? 0;
      if (d === "aplicada") n.aplicadas++;
      niveis.set(e.nivel, n);
    }
  }
  const decididas = r.aplicadas + r.descartadas;
  if (decididas) r.acerto = r.aplicadas / decididas;
  if (r.aplicadas) r.custoPorAplicada = r.custo / r.aplicadas;
  r.porNivel = [...niveis].map(([nivel, v]) => ({ nivel, ...v }));
  return r;
}
