import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEvent } from "../claude/session.js";
import { planRoll } from "../lib/roll.js";
import { newTab, reducer } from "../state/reducer.js";
import type { AppState, Block } from "../state/types.js";
import { AcpSession } from "./acp.js";
import { grokProvider } from "./grok.js";

/** A fake `grok agent stdio`: answers the ACP handshake, reports the context size, says "ok". */
const FAKE = `
import json, sys
open(sys.argv[1], "w").write(json.dumps(sys.argv[2:]))
def out(m): sys.stdout.write(json.dumps(m) + "\\n"); sys.stdout.flush()
for line in sys.stdin:
    m = json.loads(line)
    i, method = m.get("id"), m.get("method")
    if method == "initialize": out({"jsonrpc": "2.0", "id": i, "result": {"protocolVersion": 1}})
    elif method == "authenticate": out({"jsonrpc": "2.0", "id": i, "result": {}})
    elif method == "session/new": out({"jsonrpc": "2.0", "id": i, "result": {"sessionId": "abc"}})
    elif method == "session/prompt":
        upd = lambda u: out({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "abc", "update": u}})
        upd({"sessionUpdate": "usage_update", "used": 90000, "size": 256000})
        upd({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "ok"}})
        out({"jsonrpc": "2.0", "id": i, "result": {"stopReason": "end_turn"}})
`;

function fakeGrok() {
  const dir = mkdtempSync(join(tmpdir(), "phx-acp-"));
  const script = join(dir, "grok.py");
  const argv = join(dir, "argv.json");
  writeFileSync(script, FAKE);
  const provider = {
    ...grokProvider,
    usage: undefined,
    command: (model?: string, effort?: string) => ({ cmd: "python3", args: [script, argv, ...grokProvider.command(model, effort).args] }),
  };
  return { provider, argv: () => JSON.parse(readFileSync(argv, "utf8")) as string[] };
}

/** Runs one turn and returns every event until the result. */
function turn(session: AcpSession): Promise<SessionEvent[]> {
  const events: SessionEvent[] = [];
  return new Promise((resolve) => {
    session.subscribe((e) => {
      events.push(e);
      if (e.type === "result") resolve(events);
    });
    session.send("oi");
  });
}

describe("grok effort", () => {
  test("Phoenix's effort reaches grok, so it does not reason at its default high", () => {
    expect(grokProvider.command("grok", "low").args).toEqual(["agent", "--reasoning-effort", "low", "stdio"]);
    expect(grokProvider.command("grok:grok-4.7-build-fast", "medium").args).toEqual(["agent", "-m", "grok-4.7-build-fast", "--reasoning-effort", "medium", "stdio"]);
  });

  test("an effort grok does not know is left out", () => {
    expect(grokProvider.command("grok", "max").args).toEqual(["agent", "stdio"]);
    expect(grokProvider.command("grok").args).toEqual(["agent", "stdio"]);
  });
});

describe("grok session over ACP", () => {
  test("starts with the effort flag and reports the real context size", async () => {
    const { provider, argv } = fakeGrok();
    const session = new AcpSession(provider, { cwd: tmpdir(), model: "grok", effort: "low" });
    const events = await turn(session);
    session.stop();
    expect(argv()).toEqual(["agent", "--reasoning-effort", "low", "stdio"]);
    expect(events).toContainEqual({ type: "context", tokens: 90000 });
    const result = events.find((e) => e.type === "result");
    expect(result).toMatchObject({ isError: false, sessionId: "grok:abc", contextWindow: 256000 });
  });

  test("the reported size makes the next message roll, even when the visible chat is short", async () => {
    const { provider } = fakeGrok();
    const session = new AcpSession(provider, { cwd: tmpdir(), model: "grok", effort: "low" });
    const events = await turn(session);
    session.stop();

    const blocks: Block[] = [
      { kind: "user", id: "u1", text: "corrige o login" },
      { kind: "text", id: "a1", text: "feito" },
      { kind: "user", id: "u2", text: "agora os testes" },
    ];
    let state = { tabs: [{ ...newTab("/proj", "grok"), id: "t", blocks }], active: 0 } as unknown as AppState;
    for (const event of events) state = reducer(state, { type: "session", tabId: "t", event });
    const tab = state.tabs[0]!;
    expect(tab.contextUsed).toBe(90000);
    expect(tab.sessionId).toBe("grok:abc");
    // Three short messages would estimate to a few tokens; the real 90k is past the 80k cap.
    const roll = planRoll(tab);
    expect(roll?.notice).toContain("~90k tokens");
    expect(roll?.brief).toContain("Objetivo: corrige o login");
  });
});
