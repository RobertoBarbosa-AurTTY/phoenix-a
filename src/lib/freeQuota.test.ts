import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FREE_TOOL_ROUNDS, type ToolBudget, freeQuota, noteFreeRequest, observeTool, utcDay } from "./freeQuota.js";

const dir = mkdtempSync(join(tmpdir(), "free-quota-"));
const file = join(dir, "free-quota.json");

describe("free quota", () => {
  test("counts inside the UTC day and starts over at midnight", () => {
    const day = new Date("2026-12-13T23:30:00Z");
    const next = new Date("2026-12-14T00:00:00Z");
    expect(utcDay(day)).toBe("2026-12-13");
    expect(noteFreeRequest(day, file).used).toBe(1);
    expect(noteFreeRequest(day, file).used).toBe(2);
    expect(freeQuota(day, file).used).toBe(2);
    expect(freeQuota(next, file).used).toBe(0);
    expect(noteFreeRequest(next, file).used).toBe(1);
    expect(freeQuota(next, file).used).toBe(1);
  });
});

describe("observeTool", () => {
  test("parallel tools in one message are one round, and the 8th round stops", () => {
    let b: ToolBudget = { rounds: 0, stopped: false };
    b = observeTool(b, "m1");
    b = observeTool(b, "m1");
    expect(b).toEqual({ rounds: 1, stopped: false, messageId: "m1" });
    for (let i = 2; i < FREE_TOOL_ROUNDS; i++) b = observeTool(b, `m${i}`);
    expect(b.stopped).toBe(false);
    expect(b.rounds).toBe(FREE_TOOL_ROUNDS - 1);
    b = observeTool(b, "m8");
    expect(b.rounds).toBe(FREE_TOOL_ROUNDS);
    expect(b.stopped).toBe(true);
    expect(observeTool(b, "m9")).toBe(b);
  });
});
