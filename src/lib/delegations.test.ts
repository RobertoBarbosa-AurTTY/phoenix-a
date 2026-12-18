import { describe, expect, test } from "bun:test";
import { type DelegationEvent, readDelegations, summarizeDelegations } from "./delegations.js";
import { buildDashboard } from "./dashboard.js";

const since = new Date("2026-12-15T00:00:00Z");
const e = (over: Partial<DelegationEvent>): DelegationEvent => ({ at: "2026-12-15T12:00:00Z", id: "a", event: "created", ...over });

describe("summarizeDelegations", () => {
  test("joins created and decision by id; hit rate = applied / decided", () => {
    const r = summarizeDelegations(
      [
        e({ id: "a", level: "flash", test: 0, cost: 0.02 }),
        e({ id: "b", level: "flash", test: 1, cost: 0.03 }),
        e({ id: "c", level: "pro", test: 0, cost: 0.1 }),
        e({ id: "d", level: "flash", test: 0, cost: 0.01 }), // no decision yet
        e({ id: "a", event: "applied" }),
        e({ id: "b", event: "discarded" }),
        e({ id: "c", event: "applied" }),
      ],
      since,
    );
    expect(r).toMatchObject({ total: 4, patches: 4, testPassed: 3, applied: 2, appliedWithProof: 2, discarded: 1, pending: 1 });
    expect(r.hitRate).toBeCloseTo(2 / 3);
    expect(r.cost).toBeCloseTo(0.16);
    expect(r.costPerApplied).toBeCloseTo(0.08);
    expect(r.byLevel).toEqual([
      { level: "flash", patches: 3, applied: 1, cost: expect.closeTo(0.06) },
      { level: "pro", patches: 1, applied: 1, cost: 0.1 },
    ]);
  });

  test("a patch applied without a green test counts as no proof", () => {
    const r = summarizeDelegations([e({ id: "a" }), e({ id: "b", test: 2 }), e({ id: "a", event: "applied" }), e({ id: "b", event: "applied" })], since);
    expect(r.applied).toBe(2);
    expect(r.appliedWithProof).toBe(0);
  });

  test("empty and failed count in the total and the cost, but not in the patches", () => {
    const r = summarizeDelegations([e({ id: "a", event: "empty", cost: 0.05 }), e({ id: "b", event: "failed" })], since);
    expect(r).toMatchObject({ total: 2, patches: 0, empty: 1, failed: 1, hitRate: null, costPerApplied: null });
    expect(r.cost).toBeCloseTo(0.05);
  });

  test("only counts what started in the window; today's decision on an old patch does not count", () => {
    const r = summarizeDelegations([e({ id: "old", at: "2026-12-01T12:00:00Z", test: 0 }), e({ id: "old", event: "applied" })], since);
    expect(r.total).toBe(0);
    expect(r.applied).toBe(0);
  });

  test("no events: everything zero", () => {
    const r = summarizeDelegations([], since);
    expect(r).toMatchObject({ total: 0, patches: 0, hitRate: null, costPerApplied: null, byLevel: [] });
  });
});

describe("readDelegations", () => {
  test("a missing file gives an empty list", () => {
    expect(readDelegations("/does/not/exist/delegations.jsonl")).toEqual([]);
  });
});

describe("dashboard", () => {
  test("today and 30 days use different windows", () => {
    const now = new Date("2026-12-15T15:00:00");
    const today = new Date("2026-12-15T12:00:00").toISOString();
    const before = new Date("2026-12-01T12:00:00").toISOString();
    const p = buildDashboard([], [], 0, now, [e({ id: "a", at: today, test: 0 }), e({ id: "b", at: before, test: 0 })]);
    expect(p.delegations.today.patches).toBe(1);
    expect(p.delegations.last30Days.patches).toBe(2);
  });
});
