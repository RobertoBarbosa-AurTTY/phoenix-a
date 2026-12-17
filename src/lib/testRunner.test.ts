import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectTestCommand, discoveryPrompt, falhas, parseTestCmd, scoreboard, saveTestCommand, savedTestCommand, unsafeDeno } from "./testRunner.js";

const dir = (files: Record<string, string>) => {
  const d = mkdtempSync(join(tmpdir(), "teste-"));
  for (const [f, c] of Object.entries(files)) writeFileSync(join(d, f), c);
  return d;
};

describe("detectTestCommand", () => {
  test("bun test ganha --watch", () => {
    expect(detectTestCommand(dir({ "package.json": '{"scripts":{"test":"bun test"}}', "bun.lock": "" }))).toBe("bun test --watch");
  });
  test("deno task test", () => {
    expect(detectTestCommand(dir({ "deno.json": '{"tasks":{"test":"deno test -A"}}' }))).toBe("deno task test");
  });
  test("só test:e2e não conta (pode bater em homologação)", () => {
    expect(detectTestCommand(dir({ "deno.json": '{"tasks":{"test:e2e":"deno test -A --env-file=homolog.env"}}' }))).toBeUndefined();
  });
  test("script test que sobe a aplicação não conta", () => {
    expect(detectTestCommand(dir({ "package.json": '{"scripts":{"test":"bun --watch src/app.ts"}}' }))).toBeUndefined();
  });
  test("jest via npm", () => {
    expect(detectTestCommand(dir({ "package.json": '{"scripts":{"test":"jest"}}' }))).toBe("npm test");
  });
});

describe("scoreboard", () => {
  test("bun", () => expect(scoreboard(["bun test v1.4.5", " 3 pass", " 1 fail"])).toEqual({ pass: 3, fail: 1 }));
  test("deno", () => expect(scoreboard(["FAILED | 2 passed | 1 failed (12ms)"])).toEqual({ pass: 2, fail: 1 }));
  test("jest", () => expect(scoreboard(["Tests:       1 failed, 5 passed, 6 total"])).toEqual({ pass: 5, fail: 1 }));
  test("vale só a última execução do watch", () => {
    expect(scoreboard(["bun test v1", " 0 pass", " 2 fail", "bun test v1", " 2 pass", " 0 fail"])).toEqual({ pass: 2, fail: 0 });
  });
  test("rodando ainda não tem scoreboard", () => expect(scoreboard(["bun test v1", "x.test.ts:"])).toBeUndefined());
});

test("falhas tira as linhas que passaram e as execuções antigas", () => {
  const out = falhas(["bun test v1", "(fail) velho", "bun test v1", "(pass) a", "error: boom", "(fail) b", " 1 pass", " 1 fail"]);
  expect(out).not.toContain("velho");
  expect(out).not.toContain("(pass)");
  expect(out).toContain("error: boom");
  expect(out).toContain("(fail) b");
});

describe("descoberta pelo agente", () => {
  test("lê a última linha TESTE_CMD", () => {
    const answer = "Deixei de fora src/services (banco).\nPlacar: 65 ok.\n\nTESTE_CMD: deno test --allow-read --allow-env --watch src/";
    expect(parseTestCmd(answer)).toBe("deno test --allow-read --allow-env --watch src/");
  });
  test("tolera crases e negrito em volta", () => {
    expect(parseTestCmd("**TESTE_CMD:** `bun test --watch`")).toBe("bun test --watch");
    expect(parseTestCmd("`TESTE_CMD: bun test --watch`")).toBe("bun test --watch");
  });
  test("nenhum ou sem marca não dá comando", () => {
    expect(parseTestCmd("TESTE_CMD: nenhum — todos tocam o banco")).toBeUndefined();
    expect(parseTestCmd("não achei testes")).toBeUndefined();
  });
  test("o pedido proíbe -A e editar arquivos", () => {
    const p = discoveryPrompt("/x");
    expect(p).toContain("não use -A");
    expect(p).toContain("Não edite");
    expect(p).toContain("TESTE_CMD:");
  });
  test("trava de Deno com rede ou escrita liberada", () => {
    expect(unsafeDeno("deno test -A --watch src/")).toBe(true);
    expect(unsafeDeno("deno test --allow-read --allow-net src/")).toBe(true);
    expect(unsafeDeno("deno test --allow-read --allow-env --watch --env-file=homolog.env src/")).toBe(false);
    expect(unsafeDeno("bun test --watch")).toBe(false);
  });
  test("comando salvo por pasta, e /teste novo esquece", () => {
    const file = join(mkdtempSync(join(tmpdir(), "teste-")), "testes.json");
    saveTestCommand("/a", "bun test --watch", file);
    saveTestCommand("/b", "deno test", file);
    expect(savedTestCommand("/a", file)).toBe("bun test --watch");
    saveTestCommand("/a", undefined, file);
    expect(savedTestCommand("/a", file)).toBeUndefined();
    expect(savedTestCommand("/b", file)).toBe("deno test");
  });
});
