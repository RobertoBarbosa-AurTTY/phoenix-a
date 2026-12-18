/**
 * Contract tests: each fixture is a line of `claude -p --output-format stream-json` as the CLI sends it.
 * If a CLI update renames or moves a field Phoenix A reads, the matching test fails here.
 */
import { describe, expect, test } from "bun:test";
import { applyUsageReport, flattenContent, limitsFromUsageReport, StreamParser } from "./streamJson.js";

const parse = (msg: unknown, p = new StreamParser()) => p.parse(msg);

describe("system", () => {
  test("init: session, model, MCP servers and slash commands", () => {
    const { events } = parse({
      type: "system",
      subtype: "init",
      session_id: "s1",
      model: "claude-sonnet-5-5",
      mcp_servers: [{ name: "deepseek", status: "connected" }],
      slash_commands: ["compact", "review"],
    });
    expect(events).toEqual([
      { type: "init", sessionId: "s1", model: "claude-sonnet-5-5", mcpServers: [{ name: "deepseek", status: "connected" }], slashCommands: ["compact", "review"] },
    ]);
  });

  test("init without optional fields still yields an event", () => {
    const { events } = parse({ type: "system", subtype: "init", session_id: "s1" });
    expect(events[0]).toMatchObject({ type: "init", model: "", mcpServers: [], slashCommands: [] });
  });

  test("thinking_tokens becomes thinking; other subtypes are ignored", () => {
    expect(parse({ type: "system", subtype: "thinking_tokens" }).events).toEqual([{ type: "thinking" }]);
    expect(parse({ type: "system", subtype: "hook_started" }).events).toEqual([]);
  });
});

describe("stream_event", () => {
  const ev = (event: unknown) => ({ type: "stream_event", event });

  test("message_start gives the context size (input + cache read + cache creation)", () => {
    const { events } = parse(ev({ type: "message_start", message: { id: "m1", usage: { input_tokens: 10, cache_read_input_tokens: 200, cache_creation_input_tokens: 5 } } }));
    expect(events).toEqual([{ type: "message-start", contextTokens: 215 }]);
  });

  test("text block: text-start, then deltas keyed by message id and index", () => {
    const p = new StreamParser();
    p.parse(ev({ type: "message_start", message: { id: "m1" } }));
    expect(p.parse(ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })).events).toEqual([{ type: "text-start", key: "m1:0" }]);
    expect(p.parse(ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hello" } })).events).toEqual([
      { type: "text-delta", key: "m1:0", text: "hello" },
    ]);
  });

  test("tool_use block and thinking block", () => {
    const p = new StreamParser();
    p.parse(ev({ type: "message_start", message: { id: "m1" } }));
    expect(p.parse(ev({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "Edit" } })).events).toEqual([
      { type: "tool-start", id: "t1", name: "Edit", messageId: "m1" },
    ]);
    expect(p.parse(ev({ type: "content_block_start", index: 2, content_block: { type: "thinking" } })).events).toEqual([{ type: "thinking" }]);
  });

  test("message_delta carries the per-call usage", () => {
    expect(parse(ev({ type: "message_delta", usage: { output_tokens: 42 } })).events).toEqual([{ type: "usage", usage: { output_tokens: 42 } }]);
    expect(parse(ev({ type: "message_delta" })).events).toEqual([]);
  });

  test("non-text deltas and unknown stream events are ignored", () => {
    expect(parse(ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "{" } })).events).toEqual([]);
    expect(parse(ev({ type: "ping" })).events).toEqual([]);
    expect(parse({ type: "stream_event" }).events).toEqual([]);
  });
});

describe("assistant", () => {
  test("streamed is true only for a message whose text block was streamed", () => {
    const p = new StreamParser();
    p.parse({ type: "stream_event", event: { type: "message_start", message: { id: "m1" } } });
    p.parse({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text" } } });
    const content = [{ type: "text", text: "oi" }];
    expect(p.parse({ type: "assistant", message: { id: "m1", content } }).events).toEqual([{ type: "assistant", messageId: "m1", content, streamed: true }]);
    expect(p.parse({ type: "assistant", message: { id: "m2", content } }).events[0]).toMatchObject({ messageId: "m2", streamed: false });
  });

  test("a message without id or content does not throw", () => {
    expect(parse({ type: "assistant" }).events).toEqual([{ type: "assistant", messageId: "", content: [], streamed: false }]);
  });
});

describe("user (tool results)", () => {
  test("string and block-array results, with the error flag", () => {
    const { events } = parse({
      type: "user",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "ok" },
          { type: "tool_result", tool_use_id: "t2", is_error: true, content: [{ type: "text", text: "failed" }, { type: "image" }] },
          { type: "text", text: "ignored" },
        ],
      },
    });
    expect(events).toEqual([
      { type: "tool-result", toolUseId: "t1", text: "ok", isError: false },
      { type: "tool-result", toolUseId: "t2", text: "failed\n[image]", isError: true },
    ]);
  });

  test("a user message with plain-string content is ignored", () => {
    expect(parse({ type: "user", message: { content: "oi" } }).events).toEqual([]);
  });
});

describe("control_request", () => {
  test("can_use_tool becomes a permission event", () => {
    const { events, reply } = parse({
      type: "control_request",
      request_id: "r1",
      request: { subtype: "can_use_tool", tool_name: "Edit", tool_use_id: "t1", input: { file_path: "/a" }, description: "edits" },
    });
    expect(reply).toBeUndefined();
    expect(events).toEqual([{ type: "permission", requestId: "r1", toolName: "Edit", toolUseId: "t1", input: { file_path: "/a" }, description: "edits" }]);
  });

  test("any other subtype is answered with an error so the CLI does not hang", () => {
    const { events, reply } = parse({ type: "control_request", request_id: "r2", request: { subtype: "hook_callback" } });
    expect(events).toEqual([]);
    expect(reply).toEqual({ type: "control_response", response: { subtype: "error", request_id: "r2", error: "unsupported" } });
  });

  test("a control request is read even when it carries parent_tool_use_id", () => {
    const { events } = parse({
      type: "control_request",
      parent_tool_use_id: "p",
      request_id: "r3",
      request: { subtype: "can_use_tool", tool_name: "Bash", input: {} },
    });
    expect(events[0]).toMatchObject({ type: "permission", toolName: "Bash", toolUseId: "" });
  });
});

describe("rate_limit_event", () => {
  test("reads the 5-hour and 7-day windows", () => {
    const { events } = parse({
      type: "rate_limit_event",
      rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.4, resetsAt: 111 }, seven_day: { utilization: 0.1, resetsAt: 222 } } },
    });
    expect(events[0]).toMatchObject({ type: "limits", limits: { session: 0.4, week: 0.1, sessionResets: 111, weekResets: 222 } });
  });

  test("missing windows give empty limits, not a crash", () => {
    expect(parse({ type: "rate_limit_event" }).events[0]).toMatchObject({ type: "limits", limits: { session: undefined, week: undefined } });
  });
});

describe("result", () => {
  const result = (modelUsage: unknown, extra: object = {}) => ({
    type: "result",
    session_id: "s1",
    is_error: false,
    result: "done",
    usage: { input_tokens: 1, output_tokens: 2 },
    modelUsage,
    ...extra,
  });

  test("reports the turn, the context window and the per-model tokens", () => {
    const { events } = parse(result({ "claude-sonnet-5-5": { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 10, cacheCreationInputTokens: 0, contextWindow: 200000 } }));
    expect(events[0]).toMatchObject({
      type: "result",
      sessionId: "s1",
      isError: false,
      text: "done",
      contextWindow: 200000,
      turnTokens: { "claude-sonnet-5-5": { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 10 } },
    });
  });

  test("modelUsage adds up over the process: the second turn gets only its share", () => {
    const p = new StreamParser();
    const m = (i: number, o: number) => ({ x: { inputTokens: i, outputTokens: o, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } });
    p.parse(result(m(100, 40)));
    const second = p.parse(result(m(130, 70))).events[0];
    expect(second).toMatchObject({ turnTokens: { x: { inputTokens: 30, outputTokens: 30 } } });
  });

  test("totals that go down (new process) clamp to zero instead of negative", () => {
    const p = new StreamParser();
    p.parse(result({ x: { inputTokens: 500, outputTokens: 500 } }));
    expect(p.parse(result({ x: { inputTokens: 10, outputTokens: 10 } })).events[0]).toMatchObject({ turnTokens: { x: { inputTokens: 0, outputTokens: 0 } } });
  });

  test("is_error and a non-string result", () => {
    const e = parse(result({}, { is_error: true, result: { oops: 1 } })).events[0];
    expect(e).toMatchObject({ type: "result", isError: true, text: undefined });
  });
});

describe("drift and noise", () => {
  test("a message type the CLI added later is counted, not fatal", () => {
    const p = new StreamParser();
    expect(p.parse({ type: "new_type_2027" }).events).toEqual([]);
    p.parse({ type: "new_type_2027" });
    p.parse({});
    expect(Object.fromEntries(p.unknown)).toEqual({ new_type_2027: 2, "(no type)": 1 });
  });

  test("non-object lines (null, number) are ignored", () => {
    expect(parse(null).events).toEqual([]);
    expect(parse(42).events).toEqual([]);
  });

  test("subagent messages never reach the UI", () => {
    expect(parse({ type: "assistant", parent_tool_use_id: "p", message: { id: "m", content: [] } }).events).toEqual([]);
    expect(parse({ type: "stream_event", parent_tool_use_id: "p", event: { type: "message_start" } }).events).toEqual([]);
  });
});

describe("flattenContent", () => {
  test("string, blocks and anything else", () => {
    expect(flattenContent("a")).toBe("a");
    expect(flattenContent([{ type: "text", text: "a" }, { type: "image" }, { type: "x" }])).toBe("a\n[image]\n");
    expect(flattenContent(undefined)).toBe("");
  });
});

describe("limitsFromUsageReport", () => {
  const report =
    "You are currently using your subscription to power your Claude Code usage\n\n" +
    "Current session: 38% used · 37m of 5h · resets Dec 18, 1:40am (America/Maceio)\n" +
    "Current week (all models): 38% used · day 3 of 7 · resets Dec 22, 9am (America/Maceio)\n\n" +
    "Last 24h · 342 requests · 3 sessions\n  49%  Start fresh when you switch tasks · run /clear\n";

  test("reads the session and week percentages", () => {
    expect(limitsFromUsageReport(report)).toEqual({ session: 0.38, week: 0.38 });
  });

  test("the contribution shares are not plan percentages", () => {
    expect(limitsFromUsageReport("Last 24h · 342 requests\n  49%  Start fresh\n")).toBeUndefined();
  });

  test("a /usage result becomes a limits-report event before the result", () => {
    const { events } = new StreamParser().parse({ type: "result", session_id: "s", result: report, usage: {} });
    expect(events.map((e) => e.type)).toEqual(["limits-report", "result"]);
    expect(events[0]).toEqual({ type: "limits-report", session: 0.38, week: 0.38 });
  });
});

describe("applyUsageReport", () => {
  const now = Date.parse("2026-12-17T21:20:00Z");
  test("new percentages, live reset times kept", () => {
    const prev = { session: 0.37, week: 0.37, sessionResets: now / 1000 + 3600, weekResets: now / 1000 + 86400, at: 0 };
    expect(applyUsageReport(prev, { session: 0.38, week: 0.38 }, now)).toEqual({ ...prev, session: 0.38, week: 0.38, at: now });
  });
  test("a reset time already passed is dropped, so the new number is not shown as 0", () => {
    const prev = { session: 0.9, week: 0.37, sessionResets: now / 1000 - 60, weekResets: now / 1000 + 86400, at: 0 };
    expect(applyUsageReport(prev, { session: 0.05, week: 0.4 }, now)).toMatchObject({ session: 0.05, sessionResets: undefined, week: 0.4 });
  });
});
