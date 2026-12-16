import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastCalls, mcpToTrace, rastroMarkdown, readTrace, recordTrace, TRACE_TEXT, type TraceRow } from "./trace.js";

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
  at: "2026-12-15T12:00:00Z", origin: "tab", project: "phx", model: "sonnet", provider: "claude", prompt: "oi", answer: "olá",
  tokens_in: 10, tokens_out: 5, cache_read: 0, cost_usd: null, duration_ms: 2000, ok: true, ...over,
});

describe("recordTrace", () => {
  test("grava uma linha com o pedido mascarado e cortado", () => {
    const file = tmp();
    recordTrace(
      { project: "phx", model: "sonnet", provider: "claude", prompt: `use a chave sk-ant-${"a".repeat(30)} e o CPF 123.456.789-09 ${"x".repeat(500)}`, answer: "feito", tokens_in: 1, tokens_out: 2, cache_read: 0, cost_usd: null, duration_ms: 10, ok: true, tools: 3, cwd: "/nao/existe" },
      file,
    );
    const [r] = readTrace(file);
    expect(r!.prompt).toContain("‹CHAVE›");
    expect(r!.prompt).toContain("‹CPF›");
    expect(r!.prompt).not.toContain("sk-ant");
    expect(r!.prompt.length).toBeLessThanOrEqual(TRACE_TEXT);
    expect(r).toMatchObject({ origin: "tab", answer: "feito", tools: 3 });
    expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);
  });

  test("falha de escrita não derruba o turno", () => {
    expect(() => recordTrace({ project: "p", model: "m", provider: "claude", prompt: "a", answer: "b", tokens_in: 0, tokens_out: 0, cache_read: 0, cost_usd: null, duration_ms: 0, ok: true, cwd: "/x" }, "/proc/nao/da/pra/escrever")).not.toThrow();
  });

  test("arquivo ausente dá lista vazia", () => {
    expect(readTrace("/nao/existe/trace.jsonl")).toEqual([]);
  });
});

describe("MCP", () => {
  test("linha com pedido vira linha de rastro; linha antiga (sem pedido) some", () => {
    expect(mcpToTrace({ em: "2026-12-15T12:00:00Z", chave: "A", status: 200 })).toBeUndefined();
    expect(mcpToTrace({ em: "2026-12-15T12:00:00Z", chave: "pago", status: 200, modelo: "deepseek-flash", custo: 0.03, tokens_in: 100, tokens_out: 50, pedido: "crie teste", ms: 4000 } as never)).toMatchObject({
      origin: "mcp", provider: "deepseek", model: "deepseek-flash", cost_usd: 0.03, duration_ms: 4000, ok: true, prompt: "crie teste",
    });
  });

  test("status de erro vira ✗ com o código HTTP", () => {
    expect(mcpToTrace({ em: "2026-12-15T12:00:00Z", chave: "B", status: 429, pedido: "x" } as never)).toMatchObject({ ok: false, answer: "erro HTTP 429", provider: "free", cost_usd: 0 });
  });
});

describe("lastCalls e rastroMarkdown", () => {
  test("junta as duas fontes, mais nova primeiro, respeitando o limite", () => {
    const tabs = [row({ at: "2026-12-15T10:00:00Z", prompt: "antiga" }), row({ at: "2026-12-15T12:00:00Z", prompt: "nova" })];
    const mcp = [{ em: "2026-12-15T11:00:00Z", chave: "A" as const, status: 200, pedido: "do mcp" }];
    expect(lastCalls(tabs, mcp, 10).map((r) => r.prompt)).toEqual(["nova", "do mcp", "antiga"]);
    expect(lastCalls(tabs, mcp, 2).map((r) => r.prompt)).toEqual(["nova", "do mcp"]);
  });

  test("tabela mostra custo, erro e escapa o | do pedido", () => {
    const md = rastroMarkdown([row({ prompt: "a | b", cost_usd: 0.0123 }), row({ ok: false, answer: "timeout", provider: "deepseek", cost_usd: 0 })], 20);
    expect(md).toContain("a \\| b");
    expect(md).toContain("$0.01");
    expect(md).toContain("✗ timeout");
    expect(md).toContain("2 chamadas · 1 com erro");
  });

  test("sem chamadas: mensagem curta", () => {
    expect(rastroMarkdown([], 20)).toContain("Nenhuma chamada registrada");
  });
});
