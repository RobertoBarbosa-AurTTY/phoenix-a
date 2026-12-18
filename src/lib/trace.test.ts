import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastCalls, mcpToTrace, traceMarkdown, readTrace, recordTrace, TRACE_TEXT, type TraceRow } from "./trace.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "trace-"));
  dirs.push(d);
  return join(d, "trace.jsonl");
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const row = (over: Partial<TraceRow>): TraceRow => ({
  at: "2026-12-15T12:00:00Z", origin: "tab", project: "phx", model: "sonnet", provider: "claude", prompt: "hi", answer: "hello",
  tokens_in: 10, tokens_out: 5, cache_read: 0, cost_usd: null, duration_ms: 2000, ok: true, ...over,
});

describe("recordTrace", () => {
  test("writes a line with the prompt masked and cut", () => {
    const file = tmp();
    recordTrace(
      { project: "phx", model: "sonnet", provider: "claude", prompt: `use the key sk-ant-${"a".repeat(30)} and the CPF 123.456.789-09 ${"x".repeat(500)}`, answer: "done", tokens_in: 1, tokens_out: 2, cache_read: 0, cost_usd: null, duration_ms: 10, ok: true, tools: 3, cwd: "/does/not/exist" },
      file,
    );
    const [r] = readTrace(file);
    expect(r!.prompt).toContain("‹KEY›");
    expect(r!.prompt).toContain("‹CPF›");
    expect(r!.prompt).not.toContain("sk-ant");
    expect(r!.prompt.length).toBeLessThanOrEqual(TRACE_TEXT);
    expect(r).toMatchObject({ origin: "tab", answer: "done", tools: 3 });
    expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);
  });

  test("a failed write does not break the turn", () => {
    expect(() => recordTrace({ project: "p", model: "m", provider: "claude", prompt: "a", answer: "b", tokens_in: 0, tokens_out: 0, cache_read: 0, cost_usd: null, duration_ms: 0, ok: true, cwd: "/x" }, "/proc/cannot/write/here")).not.toThrow();
  });

  test("a missing file gives an empty list", () => {
    expect(readTrace("/does/not/exist/trace.jsonl")).toEqual([]);
  });
});

describe("MCP", () => {
  test("a line with a request becomes a trace row; an old line (no request) is dropped", () => {
    expect(mcpToTrace({ at: "2026-12-15T12:00:00Z", key: "A", status: 200 })).toBeUndefined();
    expect(mcpToTrace({ at: "2026-12-15T12:00:00Z", key: "paid", status: 200, model: "deepseek-flash", cost: 0.03, tokens_in: 100, tokens_out: 50, request: "write a test", ms: 4000 } as never)).toMatchObject({
      origin: "mcp", provider: "deepseek", model: "deepseek-flash", cost_usd: 0.03, duration_ms: 4000, ok: true, prompt: "write a test",
    });
  });

  test("an error status becomes ✗ with the HTTP code", () => {
    expect(mcpToTrace({ at: "2026-12-15T12:00:00Z", key: "B", status: 429, request: "x" } as never)).toMatchObject({ ok: false, answer: "HTTP error 429", provider: "free", cost_usd: 0 });
  });
});

describe("lastCalls and traceMarkdown", () => {
  test("merges both sources, newest first, within the limit", () => {
    const tabs = [row({ at: "2026-12-15T10:00:00Z", prompt: "old" }), row({ at: "2026-12-15T12:00:00Z", prompt: "new" })];
    const mcp = [{ at: "2026-12-15T11:00:00Z", key: "A" as const, status: 200, request: "from mcp" }];
    expect(lastCalls(tabs, mcp, 10).map((r) => r.prompt)).toEqual(["new", "from mcp", "old"]);
    expect(lastCalls(tabs, mcp, 2).map((r) => r.prompt)).toEqual(["new", "from mcp"]);
  });

  test("the table shows cost, error and escapes the | in the request", () => {
    const md = traceMarkdown([row({ prompt: "a | b", cost_usd: 0.0123 }), row({ ok: false, answer: "timeout", provider: "deepseek", cost_usd: 0 })], 20);
    expect(md).toContain("a \\| b");
    expect(md).toContain("$0.01");
    expect(md).toContain("✗ timeout");
    expect(md).toContain("2 calls · 1 with errors");
  });

  test("no calls: short message", () => {
    expect(traceMarkdown([], 20)).toContain("No calls recorded");
  });
});
