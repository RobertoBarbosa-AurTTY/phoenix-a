import { describe, expect, test } from "bun:test";
import type { UsageRow } from "./syncStore.js";
import { reportMarkdown, summarize } from "./usage.js";

const now = new Date(2026, 11, 13, 15, 0); // 13/12 15:00 local
let n = 0;
const row = (p: Partial<UsageRow>): UsageRow => ({
  id: String(n++),
  at: new Date(2026, 11, 13, 10, 0).toISOString(),
  machine: "pessoal",
  project: "api",
  model: "sonnet",
  provider: "claude",
  tokens_in: 100,
  tokens_out: 50,
  cache_read: 0,
  cost_usd: null,
  duration_ms: 2000,
  ok: true,
  ...p,
});

describe("summarize", () => {
  test("adds cost by day, model and machine; plan answers cost nothing", () => {
    const r = summarize(
      [
        row({}),
        row({ model: "deepseek", provider: "deepseek", cost_usd: 0.02, machine: "trabalho" }),
        row({ model: "deepseek", provider: "deepseek", cost_usd: 0.01, at: new Date(2026, 11, 12, 9).toISOString() }),
        row({ at: new Date(2026, 11, 1).toISOString() }), // older than 7 days
      ],
      7,
      now,
    );
    expect(r.answers).toBe(3);
    expect(r.costUsd).toBeCloseTo(0.03);
    expect(r.byDay.map((d) => d.day)).toEqual(["07/12", "08/12", "09/12", "10/12", "11/12", "12/12", "13/12"]);
    expect(r.byDay.at(-1)).toMatchObject({ answers: 2 });
    expect(r.byModel[0]).toMatchObject({ model: "deepseek", answers: 2 });
    expect(r.byMachine.map((m) => m.machine).sort()).toEqual(["pessoal", "trabalho"]);
  });

  test("finds the busiest minute of the free model", () => {
    const at = (s: number) => new Date(2026, 11, 13, 11, 30, s).toISOString();
    const r = summarize([row({ provider: "free", at: at(1) }), row({ provider: "free", at: at(30) }), row({ provider: "free", at: at(59) })], 1, now);
    expect(r.freePeakPerMinute).toBe(3);
  });

  test("average time per model", () => {
    const r = summarize([row({ duration_ms: 1000 }), row({ duration_ms: 3000 })], 1, now);
    expect(r.byModel[0]!.avgSeconds).toBe(2);
  });
});

describe("reportMarkdown", () => {
  test("empty history says so", () => {
    expect(reportMarkdown(summarize([], 7, now), "x")).toContain("Nenhuma resposta");
  });

  test("has the chart, the model table and the free warning near the limit", () => {
    const at = (s: number) => new Date(2026, 11, 13, 11, 30, s).toISOString();
    const rows = Array.from({ length: 25 }, (_, i) => row({ provider: "free", model: "free", cost_usd: 0, at: at(i) }));
    const md = reportMarkdown(summarize(rows, 7, now), "todos os computadores");
    expect(md).toContain("```chart");
    expect(md).toContain("| free | 25 |");
    expect(md).toContain("grátis |");
    expect(md).toContain("[!WARNING]");
  });
});
