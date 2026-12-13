import { describe, expect, test } from "bun:test";
import type { Block, Tab } from "../state/types.js";
import { BRIEF_CHARS, estimateTokens, planRoll, rollLimit, sessionBrief, shouldRoll } from "./roll.js";

function tab(over: Partial<Tab> = {}): Tab {
  return {
    id: "t",
    cwd: "/proj",
    name: "proj",
    sessionId: "s1",
    blocks: [],
    busy: false,
    thinking: false,
    queue: [],
    pendingContext: [],
    mcp: [],
    slashCommands: [],
    contextFiles: [],
    tasks: [],
    tokensIn: 0,
    tokensOut: 0,
    cacheRead: 0,
    contextUsed: 0,
    contextWindow: 200_000,
    mode: "agent",
    alwaysAllow: [],
    conversations: [],
    ...over,
  };
}

const user = (id: string, text: string): Block => ({ kind: "user", id, text });
const answer = (id: string, text: string): Block => ({ kind: "text", id, text });

describe("rollLimit", () => {
  test("cached models roll at 80k, and sooner when the window is smaller", () => {
    expect(rollLimit(200_000, true)).toBe(80_000);
    expect(rollLimit(100_000, true)).toBe(50_000);
  });
  test("the free model rolls at 40k because every token is resent", () => {
    expect(rollLimit(200_000, false)).toBe(40_000);
  });
});

describe("shouldRoll", () => {
  const two: Block[] = [user("u1", "arruma o cache"), answer("a1", "feito"), user("u2", "e o teste?")];

  test("a short or unstarted session keeps going", () => {
    expect(shouldRoll(tab({ blocks: two, contextUsed: 90_000, sessionId: undefined }))).toBe(false);
    expect(shouldRoll(tab({ blocks: [user("u1", "oi")], contextUsed: 90_000 }))).toBe(false);
    expect(shouldRoll(tab({ blocks: two, contextUsed: 20_000 }))).toBe(false);
  });

  test("past the cap, the next message opens a new session", () => {
    expect(shouldRoll(tab({ blocks: two, contextUsed: 80_000 }))).toBe(true);
    expect(shouldRoll(tab({ blocks: two, contextUsed: 40_000 }), false)).toBe(true);
    expect(shouldRoll(tab({ blocks: two, contextUsed: 40_000, permission: { requestId: "r", toolName: "Bash", toolUseId: "t", input: {} } }))).toBe(false);
  });

  test("without a reported size, the transcript is estimated, and an old era does not count", () => {
    const huge = (id: string): Block => ({ kind: "tool", id, name: "Read", input: {}, status: "ok", startedAt: 1, expanded: false, result: "x".repeat(100_000) });
    const blocks = [user("u0", "antes"), huge("t1"), huge("t2"), user("u1", "meio"), user("u2", "e aí?")];
    expect(estimateTokens(blocks)).toBeGreaterThan(40_000);
    expect(shouldRoll(tab({ blocks }), false)).toBe(true);
    expect(shouldRoll(tab({ blocks, foldedAt: "t2" }), false)).toBe(false);
  });
});

describe("sessionBrief", () => {
  test("keeps the goal, the latest ask, the files and the open task, and drops the tool body", () => {
    const blocks: Block[] = [
      user("u1", "quero o cache do prefixo estável"),
      { kind: "tool", id: "rd", name: "Read", input: { file_path: "/proj/src/lib/prune.ts" }, status: "ok", startedAt: 1, expanded: false, result: "CONTEUDO GIGANTE ".repeat(500) },
      answer("a1", "O prefixo ficou congelado. O próximo passo é o teste."),
      user("u2", "pode testar"),
    ];
    const brief = sessionBrief(blocks, {
      cwd: "/proj",
      tasks: [{ content: "rodar os testes", status: "pending" }],
      foldedBrief: undefined,
    });
    expect(brief).toBeDefined();
    expect(brief!.length).toBeLessThanOrEqual(BRIEF_CHARS);
    expect(brief).toContain("Objetivo: quero o cache do prefixo estável");
    expect(brief).toContain("Último pedido: pode testar");
    expect(brief).toContain("src/lib/prune.ts");
    expect(brief).toContain("rodar os testes");
    expect(brief).not.toContain("CONTEUDO GIGANTE");
  });

  test("a long era still fits in the cap", () => {
    const blocks: Block[] = [user("u1", "a".repeat(5_000)), answer("a1", "b".repeat(5_000)), user("u2", "c".repeat(5_000))];
    const brief = sessionBrief(blocks, { cwd: "/proj", tasks: [], foldedBrief: undefined })!;
    expect(brief.length).toBeLessThanOrEqual(BRIEF_CHARS);
  });
});

describe("planRoll", () => {
  test("the notice names the size and carries the same brief", () => {
    const blocks: Block[] = [user("u1", "primeira"), answer("a1", "ok"), user("u2", "segunda")];
    const plan = planRoll(tab({ blocks, contextUsed: 91_000 }));
    expect(plan?.brief).toContain("Último pedido: segunda");
    expect(plan?.notice).toContain("91k");
    expect(plan?.notice).toContain(plan?.brief ?? "");
  });
});
