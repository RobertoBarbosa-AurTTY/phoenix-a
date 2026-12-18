import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectTestCommand, discoveryPrompt, failures, parseTestCmd, scoreboard, saveTestCommand, savedTestCommand, unsafeDeno } from "./testRunner.js";

const dir = (files: Record<string, string>) => {
  const d = mkdtempSync(join(tmpdir(), "phx-test-"));
  for (const [f, c] of Object.entries(files)) writeFileSync(join(d, f), c);
  return d;
};

describe("detectTestCommand", () => {
  test("bun test gets --watch", () => {
    expect(detectTestCommand(dir({ "package.json": '{"scripts":{"test":"bun test"}}', "bun.lock": "" }))).toBe("bun test --watch");
  });
  test("deno task test", () => {
    expect(detectTestCommand(dir({ "deno.json": '{"tasks":{"test":"deno test -A"}}' }))).toBe("deno task test");
  });
  test("test:e2e alone does not count (it may hit staging)", () => {
    expect(detectTestCommand(dir({ "deno.json": '{"tasks":{"test:e2e":"deno test -A --env-file=homolog.env"}}' }))).toBeUndefined();
  });
  test("a test script that starts the app does not count", () => {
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
  test("only the last watch run counts", () => {
    expect(scoreboard(["bun test v1", " 0 pass", " 2 fail", "bun test v1", " 2 pass", " 0 fail"])).toEqual({ pass: 2, fail: 0 });
  });
  test("still running has no score", () => expect(scoreboard(["bun test v1", "x.test.ts:"])).toBeUndefined());
});

test("failures drops passing lines and older runs", () => {
  const out = failures(["bun test v1", "(fail) old", "bun test v1", "(pass) a", "error: boom", "(fail) b", " 1 pass", " 1 fail"]);
  expect(out).not.toContain("old");
  expect(out).not.toContain("(pass)");
  expect(out).toContain("error: boom");
  expect(out).toContain("(fail) b");
});

describe("discovery by the agent", () => {
  test("reads the last TEST_CMD line", () => {
    const answer = "Left out src/services (database).\nScore: 65 ok.\n\nTEST_CMD: deno test --allow-read --allow-env --watch src/";
    expect(parseTestCmd(answer)).toBe("deno test --allow-read --allow-env --watch src/");
  });
  test("tolerates backticks and bold around it", () => {
    expect(parseTestCmd("**TEST_CMD:** `bun test --watch`")).toBe("bun test --watch");
    expect(parseTestCmd("`TEST_CMD: bun test --watch`")).toBe("bun test --watch");
  });
  test("none or no mark gives no command", () => {
    expect(parseTestCmd("TEST_CMD: none — they all hit the database")).toBeUndefined();
    expect(parseTestCmd("found no tests")).toBeUndefined();
  });
  test("the prompt forbids -A and editing files", () => {
    const p = discoveryPrompt("/x");
    expect(p).toContain("do not use -A");
    expect(p).toContain("Do not edit");
    expect(p).toContain("TEST_CMD:");
  });
  test("blocks Deno with network or writes allowed", () => {
    expect(unsafeDeno("deno test -A --watch src/")).toBe(true);
    expect(unsafeDeno("deno test --allow-read --allow-net src/")).toBe(true);
    expect(unsafeDeno("deno test --allow-read --allow-env --watch --env-file=homolog.env src/")).toBe(false);
    expect(unsafeDeno("bun test --watch")).toBe(false);
  });
  test("command saved per folder, and /test new forgets it", () => {
    const file = join(mkdtempSync(join(tmpdir(), "phx-test-")), "tests.json");
    saveTestCommand("/a", "bun test --watch", file);
    saveTestCommand("/b", "deno test", file);
    expect(savedTestCommand("/a", file)).toBe("bun test --watch");
    saveTestCommand("/a", undefined, file);
    expect(savedTestCommand("/a", file)).toBeUndefined();
    expect(savedTestCommand("/b", file)).toBe("deno test");
  });
});
