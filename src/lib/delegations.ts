/**
 * Delegation scorecard: did the work handed to DeepSeek (mcp/deepseek.ts, delegate_code) pay off?
 *
 * Source: ~/.cache/deepseek/delegations.jsonl, one event per line, joined by `id`:
 * - created   a patch came back (with the exit code of the test the MCP ran, when there was one);
 * - empty     the executor changed nothing; failed: it did not finish;
 * - applied / discarded   what the orchestrator decided after reviewing the diff.
 *
 * The hit rate is the share of patches that the review let in. A patch applied without a green test
 * counts apart ("no proof"), because that is a hit nobody verified.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const delegationsFile = join(homedir(), ".cache", "deepseek", "delegations.jsonl");

export interface DelegationEvent {
  at: string;
  id: string;
  event: "created" | "empty" | "failed" | "applied" | "discarded";
  level?: "flash" | "pro";
  project?: string;
  test?: number;
  turns?: number;
  cost?: number;
  files?: number;
}

export interface DelegationSummary {
  /** Delegations started in the window (patch, empty or failed). */
  total: number;
  /** Patches that came back. */
  patches: number;
  /** Patches whose test, run by the MCP, exited 0. */
  testPassed: number;
  applied: number;
  /** Applied with a green test. */
  appliedWithProof: number;
  discarded: number;
  /** Patches still waiting for a decision. */
  pending: number;
  empty: number;
  failed: number;
  /** USD really paid to DeepSeek for these delegations (peak price). */
  cost: number;
  /** cost / applied; null when nothing was applied. */
  costPerApplied: number | null;
  /** applied / (applied + discarded): of the patches decided, how many were good; null with no decision yet. */
  hitRate: number | null;
  byLevel: { level: "flash" | "pro"; patches: number; applied: number; cost: number }[];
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
  const decision = new Map<string, "applied" | "discarded">();
  for (const e of events) if (e.event === "applied" || e.event === "discarded") decision.set(e.id, e.event);

  const r: DelegationSummary = {
    total: 0, patches: 0, testPassed: 0, applied: 0, appliedWithProof: 0, discarded: 0, pending: 0,
    empty: 0, failed: 0, cost: 0, costPerApplied: null, hitRate: null, byLevel: [],
  };
  const levels = new Map<"flash" | "pro", { patches: number; applied: number; cost: number }>();
  for (const e of events) {
    if (e.event === "applied" || e.event === "discarded" || new Date(e.at) < since) continue;
    r.total++;
    r.cost += e.cost ?? 0;
    if (e.event === "empty") r.empty++;
    if (e.event === "failed") r.failed++;
    if (e.event !== "created") continue;

    r.patches++;
    const green = e.test === 0;
    if (green) r.testPassed++;
    const d = decision.get(e.id);
    if (d === "applied") {
      r.applied++;
      if (green) r.appliedWithProof++;
    } else if (d === "discarded") r.discarded++;
    else r.pending++;
    if (e.level) {
      const n = levels.get(e.level) ?? { patches: 0, applied: 0, cost: 0 };
      n.patches++;
      n.cost += e.cost ?? 0;
      if (d === "applied") n.applied++;
      levels.set(e.level, n);
    }
  }
  const decided = r.applied + r.discarded;
  if (decided) r.hitRate = r.applied / decided;
  if (r.applied) r.costPerApplied = r.cost / r.applied;
  r.byLevel = [...levels].map(([level, v]) => ({ level, ...v }));
  return r;
}
