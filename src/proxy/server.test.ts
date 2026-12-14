import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startProxy } from "./server.js";

const big = "y".repeat(4000);

function turn(n: number) {
  return [
    { role: "user", content: "faz" },
    { role: "assistant", content: [{ type: "tool_use", id: `t${n}`, name: "Read", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: `t${n}`, content: big }] },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
  ];
}

/** Fake upstream in this process. The client is another process in production; here a timeout guards a stall. */
function upstream(responseText = "data: [DONE]\n\n") {
  let seen = "";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      seen = await req.text();
      return new Response(responseText, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    body: () => seen,
    stop: () => server.stop(true),
  };
}

describe("proxy", () => {
  test("forwards a pruned body and streams the upstream response", async () => {
    const up = upstream();
    const proxy = startProxy({ target: up.origin, prune: true });
    try {
      const messages = Array.from({ length: 4 }, (_, i) => turn(i)).flat();
      const res = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer test" },
        body: JSON.stringify({ model: "free", messages }),
        signal: AbortSignal.timeout(5000),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("[DONE]");
      const forwarded = JSON.parse(up.body());
      expect(forwarded.model).toBe("free");
      const notes = forwarded.messages.filter(
        (m: { content?: unknown }) =>
          Array.isArray(m.content) && String(m.content[0]?.content ?? "").startsWith("[podado:"),
      );
      // keepRecent defaults to 2, so the two older turns are notes and the last two keep the body.
      expect(notes).toHaveLength(2);
      expect(notes[0].content[0].tool_use_id).toBe("t0");
      const last = forwarded.messages.filter(
        (m: { content?: unknown }) => Array.isArray(m.content) && m.content[0]?.type === "tool_result",
      );
      expect(last.at(-1).content[0].content).toBe(big);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test("with pruning off, the body reaches the upstream unchanged", async () => {
    const up = upstream();
    const proxy = startProxy({ target: up.origin, prune: false });
    try {
      const messages = Array.from({ length: 4 }, (_, i) => turn(i)).flat();
      const raw = JSON.stringify({ messages });
      const res = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
        signal: AbortSignal.timeout(5000),
      });
      expect(res.status).toBe(200);
      expect(up.body()).toBe(raw);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test("counts a forwarded model call and refuses the next one without calling upstream", async () => {
    const up = upstream();
    let used = 0;
    const proxy = startProxy({
      target: up.origin,
      admit: () => (used >= 1 ? "limite diário do free esgotado" : undefined),
      onForward: () => used++,
    });
    try {
      const first = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [] }),
        signal: AbortSignal.timeout(5000),
      });
      expect(first.status).toBe(200);
      expect(used).toBe(1);
      expect(up.body()).toContain("messages");
      const second = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(5000),
      });
      expect(second.status).toBe(400);
      expect(await second.text()).toContain("limite diário");
      expect(used).toBe(1);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test("tracks SSE usage, cost and cache hit, logs it and exposes /_proxy/cost", async () => {
    const sse = [
      'event: message_start\ndata: {"type":"message_start","message":{"model":"deepseek-v4-pro","usage":{"input_tokens":100,"cache_read_input_tokens":900,"cache_creation_input_tokens":0,"output_tokens":1}}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":50}}\n\n',
      "data: [DONE]\n\n",
    ].join("");
    const up = upstream(sse);
    const dir = await mkdtemp(join(tmpdir(), "phoenix-proxy-"));
    const log = join(dir, "proxy.jsonl");
    const proxy = startProxy({ target: up.origin, prune: false, log, cost: (_m, u) => ((u.input_tokens ?? 0) + (u.output_tokens ?? 0)) / 1000 });
    try {
      const res = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4-pro", messages: [] }),
        signal: AbortSignal.timeout(5000),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("[DONE]");
      const cost = (await (await fetch(`${proxy.url}/_proxy/cost`)).json()) as any;
      expect(cost.mode).toBe("monitor");
      expect(cost.calls).toBe(1);
      expect(cost.input).toBe(100);
      expect(cost.cacheRead).toBe(900);
      expect(cost.output).toBe(50);
      expect(cost.cacheHitPct).toBe(90);
      expect(cost.costUsd).toBeCloseTo(0.15, 6);
      expect(cost.byModel["deepseek-v4-pro"].calls).toBe(1);
      expect(cost.last[0].model).toBe("deepseek-v4-pro");
      const line = JSON.parse((await readFile(log, "utf8")).trim());
      expect(line.cacheHitPct).toBe(90);
      expect(line.usd).toBeCloseTo(0.15, 6);
    } finally {
      proxy.stop();
      up.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("switches mode at runtime between monitor, auto and prune", async () => {
    const up = upstream();
    const proxy = startProxy({ target: up.origin, prune: false });
    const messages = Array.from({ length: 4 }, (_, i) => turn(i)).flat();
    try {
      expect((await (await fetch(`${proxy.url}/_proxy/mode`)).json()) as any).toEqual({ mode: "monitor" });
      const on = await fetch(`${proxy.url}/_proxy/mode`, { method: "POST", body: JSON.stringify({ mode: "prune" }) });
      expect((await on.json()) as any).toEqual({ mode: "prune" });
      expect((await fetch(`${proxy.url}/_proxy/mode`, { method: "POST", body: JSON.stringify({ mode: "x" }) })).status).toBe(400);

      await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "free", messages }),
        signal: AbortSignal.timeout(5000),
      });
      const pruned = JSON.parse(up.body());
      const notes = pruned.messages.filter(
        (m: { content?: unknown }) => Array.isArray(m.content) && String(m.content[0]?.content ?? "").startsWith("[podado:"),
      );
      expect(notes).toHaveLength(2);

      const off = await fetch(`${proxy.url}/_proxy/mode`, { method: "POST", body: JSON.stringify({ prune: false }) });
      expect((await off.json()) as any).toEqual({ mode: "monitor" });
      const raw = JSON.stringify({ model: "free", messages });
      await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: raw,
        signal: AbortSignal.timeout(5000),
      });
      expect(up.body()).toBe(raw);
    } finally {
      proxy.stop();
      up.stop();
    }
  });

  test("auto prunes only after a cold cache call and keeps pruning from then on", async () => {
    const warm = [
      'event: message_start\ndata: {"type":"message_start","message":{"model":"deepseek-v4-pro","usage":{"input_tokens":100,"cache_read_input_tokens":900,"cache_creation_input_tokens":0,"output_tokens":1}}}\n\n',
      "data: [DONE]\n\n",
    ].join("");
    const cold = [
      'event: message_start\ndata: {"type":"message_start","message":{"model":"deepseek-v4-pro","usage":{"input_tokens":4000,"cache_read_input_tokens":0,"cache_creation_input_tokens":0,"output_tokens":1}}}\n\n',
      "data: [DONE]\n\n",
    ].join("");
    let reply = warm;
    const seen: string[] = [];
    const up = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        seen.push(await req.text());
        return new Response(reply, { status: 200, headers: { "content-type": "text/event-stream" } });
      },
    });
    const origin = `http://127.0.0.1:${up.port}`;
    const proxy = startProxy({ target: origin, prune: "auto" });
    const messages = Array.from({ length: 4 }, (_, i) => turn(i)).flat();
    const send = async () => {
      const res = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "deepseek-v4-pro", messages }),
        signal: AbortSignal.timeout(5000),
      });
      expect(res.status).toBe(200);
      await res.text();
    };
    const notesIn = (raw: string) =>
      JSON.parse(raw).messages.filter(
        (m: { content?: unknown }) => Array.isArray(m.content) && String(m.content[0]?.content ?? "").startsWith("[podado:"),
      ).length;
    try {
      expect((await (await fetch(`${proxy.url}/_proxy/mode`)).json()) as any).toEqual({ mode: "auto", pruning: false });

      await send(); // warm: cache read, body untouched even in auto
      expect(notesIn(seen[0])).toBe(0);
      expect(((await (await fetch(`${proxy.url}/_proxy/mode`)).json()) as any).pruning).toBe(false);

      reply = cold;
      await send(); // cold: this body is still whole, but the next one may be pruned
      expect(notesIn(seen[1])).toBe(0);
      expect(((await (await fetch(`${proxy.url}/_proxy/mode`)).json()) as any).pruning).toBe(true);

      reply = warm;
      await send(); // pruned prompt: cache is cold again by definition, stays pruned
      expect(notesIn(seen[2])).toBe(2);

      await fetch(`${proxy.url}/_proxy/mode`, { method: "POST", body: JSON.stringify({ mode: "auto" }) });
      expect(((await (await fetch(`${proxy.url}/_proxy/mode`)).json()) as any).pruning).toBe(false);
    } finally {
      proxy.stop();
      up.stop(true);
    }
  });
});
