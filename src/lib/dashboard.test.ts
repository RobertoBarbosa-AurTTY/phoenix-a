import { describe, expect, test } from "bun:test";
import { buildDashboard, type McpLine } from "./dashboard.js";
import type { UsageRow } from "./syncStore.js";

const now = new Date("2026-12-15T15:00:00Z");
const row = (over: Partial<UsageRow>): UsageRow => ({
  id: "x", at: "2026-12-15T14:00:00Z", machine: "m", project: "p", model: "sonnet", provider: "claude",
  tokens_in: 0, tokens_out: 0, cache_read: 0, cost_usd: null, duration_ms: 0, ok: true, ...over,
});

describe("buildDashboard", () => {
  test("sums per backend, UTC quota and economy at the Opus price", () => {
    const rows = [
      row({ model: "sonnet", tokens_in: 1e6 }), // $2 on the API, billed by the plan
      row({ provider: "deepseek", model: "deepclaude-flash", tokens_out: 1e6, cost_usd: 1.2 }), // Opus: $20
      row({ provider: "free", model: "free", tokens_in: 1e6 }), // Opus: $4
      row({ provider: "copilot", model: "copilot", tokens_in: 1e6 }), // ignored
      row({ at: "2026-12-10T14:00:00Z", provider: "deepseek", cost_usd: 9 }), // another day
    ];
    const mcp: McpLine[] = [
      { at: "2026-12-15T13:00:00Z", key: "B", status: 200, tokens_in: 1e6 }, // Opus: $4
      { at: "2026-12-15T13:01:00Z", key: "A", status: 200 }, // old line, no tokens
      { at: "2026-12-15T13:02:00Z", key: "paid", status: 200, tokens_out: 1e6, cost: 0.8 }, // Opus: $20
    ];
    const p = buildDashboard(rows, mcp, 5, now);
    const [claude, deepseek, freeA, freeB] = p.lines;
    expect(claude!.paid).toBeNull();
    expect(claude!.claudeEquiv).toBeCloseTo(2);
    expect(deepseek!.calls).toBe(2);
    expect(deepseek!.paid).toBeCloseTo(2);
    expect(freeA!.quota).toEqual({ used: 6, limit: 200 });
    expect(freeB!.quota).toEqual({ used: 1, limit: 200 });
    expect(p.paidUsd).toBeCloseTo(2);
    expect(p.savedUsd).toBeCloseTo(20 + 20 + 4 + 4 - 2);
  });

  test("no data: everything zero", () => {
    const p = buildDashboard([], [], 0, now);
    expect(p.paidUsd).toBe(0);
    expect(p.savedUsd).toBe(0);
    expect(p.lines.map((l) => l.calls)).toEqual([0, 0, 0, 0]);
  });
});
