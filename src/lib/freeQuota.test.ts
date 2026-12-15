import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptFreeUsed, applySyncedFree, freeQuota, freeUsedLocal, noteFreeRequest, setRemoteFreeUsage, utcDay } from "./freeQuota.js";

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

describe("sync", () => {
  const day = new Date("2026-12-13T10:00:00Z");
  const mine = join(mkdtempSync(join(tmpdir(), "free-quota-sync-")), "free-quota.json");

  test("the other machines' count adds to the total, and only the local count is uploaded", () => {
    noteFreeRequest(day, mine);
    noteFreeRequest(day, mine);
    setRemoteFreeUsage(utcDay(day), 5);
    expect(freeQuota(day, mine)).toMatchObject({ used: 2, others: 5, total: 7 });
    expect(freeUsedLocal(day, mine)).toMatchObject({ used: 2, total: 2 });
  });

  test("a larger local row from the database is adopted, a smaller one is ignored", () => {
    adoptFreeUsed(40, day, mine);
    expect(freeQuota(day, mine).used).toBe(40);
    adoptFreeUsed(3, day, mine);
    expect(freeQuota(day, mine).used).toBe(40);
  });

  test("a sync for another day does not touch today's count", () => {
    const before = freeQuota(day, mine);
    applySyncedFree("2026-12-12", 99, 99, day, mine);
    expect(freeQuota(day, mine)).toEqual(before);
  });
});
