/**
 * A local HTTP proxy in front of an Anthropic-compatible endpoint.
 *
 * Phoenix A rewrites ANTHROPIC_BASE_URL per backend (see providers/sandbase.ts and
 * providers/deepseek.ts); pointing it here instead gives one place to see and change
 * the real request:
 * - history pruning (lib/prune.ts) for providers without a prompt cache, where every
 *   resent token is paid in full;
 * - usage/cost tracking (real time, per model call) and cache-hit logging;
 * - runtime control: GET/POST /_proxy/mode (monitor | auto | prune) and GET /_proxy/cost.
 *
 * `auto` prunes only when it does not cost a prompt-cache hit: a cold last call (cacheRead 0)
 * is changed, a warm one keeps whatever the previous call decided. Switching back and forth
 * would make every prompt a cache miss, which is more expensive than not pruning at all.
 *
 * One server per upstream+config, started lazily on first use and reused.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pruneMessages } from "../lib/prune.js";

export interface ProxyHandle {
  /** Base URL to put in ANTHROPIC_BASE_URL (no trailing slash). */
  url: string;
  stop(): void;
}

export type ProxyMode = "monitor" | "auto" | "prune";

/** Token counts as Anthropic-compatible responses report them. */
export interface ProxyUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export interface ProxyCall {
  at: string;
  model?: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** Share of prompt tokens served from the prompt cache (0–100). */
  cacheHitPct: number;
  usd: number;
  ms: number;
  status: number;
  pruned: number;
}

export interface ProxyCostSnapshot {
  mode: ProxyMode;
  calls: number;
  failed: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  cacheHitPct: number;
  costUsd: number;
  byModel: Record<string, { calls: number; input: number; cacheRead: number; cacheWrite: number; output: number; cacheHitPct: number; costUsd: number }>;
  /** Most recent calls, newest first. */
  last: ProxyCall[];
}

interface ProxyOptions {
  /** Upstream origin, e.g. https://api.sandbase.ai */
  target: string;
  /**
   * Start applying history pruning: true = "prune", false = "monitor",
   * "auto" = prune only when the previous call found the prompt cache cold.
   */
  prune?: boolean | "auto";
  /**
   * Model POSTs (path contains "messages") are forwarded only when this returns
   * undefined. A string is refused locally, so a spent daily cap never reaches
   * the provider and is not retried as a 429.
   */
  admit?: () => string | undefined;
  /** Called once per forwarded model POST. */
  onForward?: () => void;
  /** USD for one model call; absent means only tokens are counted. */
  cost?: (model: string, usage: ProxyUsage, at: Date) => number;
  /** JSONL file that gets one line per model call (cache-hit logging). */
  log?: string;
}

/** Headers not forwarded as-is: fetch sets its own framing. */
const DROP_REQUEST_HEADERS = new Set(["host", "content-length", "connection", "accept-encoding"]);
const DROP_RESPONSE_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

const servers = new Map<string, ProxyHandle>();
const MAX_LAST = 20;

/** Default JSONL log of proxied model calls. */
export function proxyLogFile(): string {
  return join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "proxy.jsonl");
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A model call: one of these is what providers count against caps and bill. */
function isModelPost(req: Request, url: URL): boolean {
  return req.method === "POST" && url.pathname.includes("messages");
}

function pct(cacheRead: number, total: number): number {
  return total > 0 ? Math.round((cacheRead / total) * 1000) / 10 : 0;
}

function emptyStats() {
  return { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: 0 };
}

/** Reads usage from an Anthropic-compatible SSE stream while passing the bytes through. */
function sseTap(onEvent: (ev: any) => void, onDone: () => void): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let buf = "";
  const feed = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    try {
      onEvent(JSON.parse(data));
    } catch {
      // Non-JSON keepalive or partial line; ignore.
    }
  };
  return new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) feed(line.replace(/\r$/, ""));
    },
    flush() {
      buf += decoder.decode();
      if (buf) feed(buf.replace(/\r$/, ""));
      onDone();
    },
  });
}

/** Starts (or reuses) a proxy for `target`. */
export function startProxy(opts: ProxyOptions): ProxyHandle {
  const metered = Boolean(opts.admit || opts.onForward);
  const key = `${opts.target}|${opts.prune === "auto" ? "auto" : opts.prune ? "prune" : "monitor"}|${metered ? "count" : "plain"}|${opts.cost ? "cost" : "nocost"}`;
  const existing = servers.get(key);
  if (existing) return existing;

  let mode: ProxyMode = opts.prune === "auto" ? "auto" : opts.prune ? "prune" : "monitor";
  /** In `auto`: whether the next prompt is pruned. Starts off so the first call still hits a warm cache. */
  let autoPrune = false;
  const stats = emptyStats();
  const byModel: ProxyCostSnapshot["byModel"] = {};
  const last: ProxyCall[] = [];
  let failed = 0;

  const record = (call: ProxyCall) => {
    const prompt = call.input + call.cacheRead + call.cacheWrite;
    stats.calls++;
    if (call.status >= 400) failed++;
    stats.input += call.input;
    stats.cacheRead += call.cacheRead;
    stats.cacheWrite += call.cacheWrite;
    stats.output += call.output;
    stats.costUsd += call.usd;
    const m = (byModel[call.model ?? "?"] ??= { ...emptyStats(), cacheHitPct: 0 });
    m.calls++;
    m.input += call.input;
    m.cacheRead += call.cacheRead;
    m.cacheWrite += call.cacheWrite;
    m.output += call.output;
    m.costUsd += call.usd;
    m.cacheHitPct = pct(m.cacheRead, m.input + m.cacheRead + m.cacheWrite);
    last.unshift(call);
    if (last.length > MAX_LAST) last.pop();
    if (opts.log) {
      try {
        mkdirSync(dirname(opts.log), { recursive: true });
        appendFileSync(opts.log, JSON.stringify(call) + "\n");
      } catch {
        // Logging is diagnostic; never break a turn over it.
      }
    }
  };

  const snapshot = (): ProxyCostSnapshot => ({
    mode,
    calls: stats.calls,
    failed,
    input: stats.input,
    cacheRead: stats.cacheRead,
    cacheWrite: stats.cacheWrite,
    output: stats.output,
    cacheHitPct: pct(stats.cacheRead, stats.input + stats.cacheRead + stats.cacheWrite),
    costUsd: Math.round(stats.costUsd * 1e6) / 1e6,
    byModel: Object.fromEntries(
      Object.entries(byModel).map(([k, v]) => [k, { ...v, costUsd: Math.round(v.costUsd * 1e6) / 1e6 }]),
    ),
    last: [...last],
  });

  const target = opts.target.replace(/\/$/, "");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 255, // model turns can be slow
    async fetch(req) {
      const inUrl = new URL(req.url);
      if (inUrl.pathname === "/_proxy/mode") {
        if (req.method === "GET") return json(mode === "auto" ? { mode, pruning: autoPrune } : { mode });
        if (req.method !== "POST") return json({ error: "use GET or POST" }, 405);
        let body: any;
        try {
          body = await req.json();
        } catch {
          return json({ error: "corpo JSON inválido" }, 400);
        }
        const next = body?.mode ?? (typeof body?.prune === "boolean" ? (body.prune ? "prune" : "monitor") : undefined);
        if (next !== "monitor" && next !== "auto" && next !== "prune") return json({ error: "mode deve ser monitor, auto ou prune" }, 400);
        mode = next;
        autoPrune = false;
        return json(next === "auto" ? { mode, pruning: autoPrune } : { mode });
      }
      if (inUrl.pathname === "/_proxy/cost") {
        if (req.method !== "GET") return json({ error: "use GET" }, 405);
        return json(snapshot());
      }

      const outUrl = `${target}${inUrl.pathname}${inUrl.search}`;
      const modelPost = isModelPost(req, inUrl);
      if (modelPost) {
        const refused = opts.admit?.();
        if (refused) {
          return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: refused } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          });
        }
        opts.onForward?.();
      }

      const headers = new Headers();
      for (const [k, v] of req.headers) {
        if (!DROP_REQUEST_HEADERS.has(k.toLowerCase())) headers.set(k, v);
      }

      const started = Date.now();
      let model: string | undefined;
      let prunedCount = 0;
      /** Whether this request's prompt was rewritten; decides the next `auto` prompt. */
      let pruningThisCall = mode === "prune";
      let body: BodyInit | undefined;
      if (req.method !== "GET" && req.method !== "HEAD") {
        const raw = await req.text();
        if (raw) {
          try {
            const parsed = JSON.parse(raw);
            if (typeof parsed?.model === "string") model = parsed.model;
            if (mode === "prune" || (mode === "auto" && autoPrune)) {
              pruningThisCall = true;
              const { body: pruned, stats: pstats } = pruneMessages(parsed);
              prunedCount = pstats.pruned;
              body = pstats.pruned ? JSON.stringify(pruned) : raw;
            } else {
              body = raw;
            }
          } catch {
            body = raw;
          }
        }
      }

      const upstream = await fetch(outUrl, {
        method: req.method,
        headers,
        body,
        // Keep the response streaming (SSE) instead of buffering the whole turn.
        signal: req.signal,
      });

      const outHeaders = new Headers();
      for (const [k, v] of upstream.headers) {
        if (!DROP_RESPONSE_HEADERS.has(k.toLowerCase())) outHeaders.set(k, v);
      }

      if (!modelPost) return new Response(upstream.body, { status: upstream.status, headers: outHeaders });

      // Track usage/cost for model calls, streaming or not.
      const usage: ProxyUsage = {};
      let usedModel = model;
      const finish = () => {
        const input = usage.input_tokens ?? 0;
        const cacheRead = usage.cache_read_input_tokens ?? 0;
        const cacheWrite = usage.cache_creation_input_tokens ?? 0;
        const output = usage.output_tokens ?? 0;
        const at = new Date();
        const usd = opts.cost && usedModel ? opts.cost(usedModel, { ...usage }, at) : 0;
        // In `auto` a cold prompt (no cache read) means the whole history is billed at full
        // price, so pruning starts and stays on: flipping back would make every prompt a
        // miss, and that costs more than the tokens pruning saves.
        if (mode === "auto" && cacheRead === 0 && !pruningThisCall) autoPrune = true;
        record({
          at: at.toISOString(),
          model: usedModel,
          input,
          cacheRead,
          cacheWrite,
          output,
          cacheHitPct: pct(cacheRead, input + cacheRead + cacheWrite),
          usd,
          ms: Date.now() - started,
          status: upstream.status,
          pruned: prunedCount,
        });
      };
      const mergeUsage = (u: ProxyUsage | undefined) => {
        if (!u) return;
        if (u.input_tokens !== undefined) usage.input_tokens = u.input_tokens;
        if (u.output_tokens !== undefined) usage.output_tokens = u.output_tokens;
        if (u.cache_read_input_tokens !== undefined) usage.cache_read_input_tokens = u.cache_read_input_tokens;
        if (u.cache_creation_input_tokens !== undefined) usage.cache_creation_input_tokens = u.cache_creation_input_tokens;
      };

      const contentType = upstream.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream") && upstream.body) {
        let done = false;
        const tapped = upstream.body.pipeThrough(
          sseTap(
            (ev) => {
              if (ev?.type === "message_start") {
                if (typeof ev.message?.model === "string") usedModel = ev.message.model;
                mergeUsage(ev.message?.usage);
              } else if (ev?.type === "message_delta") {
                mergeUsage(ev.usage);
              }
            },
            () => {
              if (done) return;
              done = true;
              finish();
            },
          ),
        );
        return new Response(tapped, { status: upstream.status, headers: outHeaders });
      }

      const buf = Buffer.from(await upstream.arrayBuffer());
      try {
        const parsed = JSON.parse(buf.toString("utf8"));
        if (typeof parsed?.model === "string") usedModel = parsed.model;
        mergeUsage(parsed?.usage);
      } catch {
        // Not JSON; still record the call with zero tokens.
      }
      finish();
      return new Response(buf, { status: upstream.status, headers: outHeaders });
    },
  });

  const handle: ProxyHandle = {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => {
      server.stop(true);
      servers.delete(key);
    },
  };
  servers.set(key, handle);
  return handle;
}
