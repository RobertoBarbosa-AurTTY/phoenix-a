import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.13";
import { flashFailures, hashRequest, QuotaError, usageWarning, withFallback } from "./deepseek.ts";

const now = new Date("2026-12-17T20:00:00Z");
const usage = (key: string, n: number) => Array.from({ length: n }, () => ({ at: "2026-12-17T10:00:00Z", key }));

Deno.test("usageWarning: warns when paid calls outnumber the free ones", () => {
  assert(usageWarning([...usage("paid", 5), ...usage("A", 1)], now).includes("5 paid calls against 1 free"));
});

Deno.test("usageWarning: quiet with little usage, with the free ones keeping up, or on another day", () => {
  assertEquals(usageWarning(usage("paid", 2), now), "");
  assertEquals(usageWarning([...usage("paid", 4), ...usage("B", 4)], now), "");
  assertEquals(usageWarning([{ at: "2026-12-16T10:00:00Z", key: "paid" }, { at: "2026-12-16T10:00:00Z", key: "paid" }, { at: "2026-12-16T10:00:00Z", key: "paid" }], now), "");
});

Deno.test("withFallback: uses the requested key when it answers", async () => {
  const r = await withFallback("A", (c) => Promise.resolve(`ok ${c}`));
  assertEquals(r, { output: "ok A", key: "A" });
});

Deno.test("withFallback: an exhausted quota moves to the other key", async () => {
  const r = await withFallback("A", (c) => c === "A" ? Promise.reject(new QuotaError("quota A")) : Promise.resolve("ok B"));
  assertEquals(r, { output: "ok B", key: "B" });
});

Deno.test("withFallback: both out of quota become a single error", async () => {
  await assertRejects(() => withFallback("B", (c) => Promise.reject(new QuotaError(`quota ${c}`))), Error, "key A too");
});

Deno.test("withFallback: an error that is not about quota does not switch keys", async () => {
  let calls = 0;
  await assertRejects(() => withFallback("A", () => (calls++, Promise.reject(new Error("500")))), Error, "500");
  assertEquals(calls, 1);
});

const ev = (extra: Record<string, unknown>) => ({ at: "2026-12-17T19:00:00Z", level: "flash", project: "p", ...extra });

Deno.test("flashFailures: counts failed, empty and a test that did not pass", () => {
  const e = [ev({ event: "failed" }), ev({ event: "empty" }), ev({ event: "created", test: 1 }), ev({ event: "created", test: 0 }), ev({ event: "created" })];
  assertEquals(flashFailures(e, "p", now.getTime()), 3);
});

Deno.test("flashFailures: ignores another project, the pro level and events older than 2 h", () => {
  const e = [ev({ event: "failed", project: "other" }), ev({ event: "failed", level: "pro" }), ev({ event: "failed", at: "2026-12-17T16:00:00Z" })];
  assertEquals(flashFailures(e, "p", now.getTime()), 0);
});

Deno.test("hashRequest: same for the same request, different if anything changes", async () => {
  const a = await hashRequest("s", "request", 3000);
  assertEquals(a, await hashRequest("s", "request", 3000));
  assert(a !== await hashRequest("s", "request2", 3000));
  assert(a !== await hashRequest("other", "request", 3000));
  assert(a !== await hashRequest("s", "request", 1000));
});
