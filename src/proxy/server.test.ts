import { describe, expect, test } from "bun:test";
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
function upstream() {
  let seen = "";
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      seen = await req.text();
      return new Response("data: [DONE]\n\n", {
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
});
