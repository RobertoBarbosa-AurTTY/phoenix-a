/**
 * A local HTTP proxy in front of an Anthropic-compatible endpoint.
 *
 * Phoenix A already rewrites ANTHROPIC_BASE_URL per backend (see providers/sandbase.ts);
 * pointing it here instead gives one place to see and change the real request:
 * - history pruning (lib/prune.ts) for providers without a prompt cache, where every
 *   resent token is paid in full;
 * - nothing else is touched: path, query, headers and the response stream pass through.
 *
 * One server per upstream, started lazily on first use and reused.
 */
import { pruneMessages } from "../lib/prune.js";

export interface ProxyHandle {
  /** Base URL to put in ANTHROPIC_BASE_URL (no trailing slash). */
  url: string;
  stop(): void;
}

interface ProxyOptions {
  /** Upstream origin, e.g. https://api.sandbase.ai */
  target: string;
  /** Prune old tool outputs before forwarding. */
  prune?: boolean;
  /**
   * Model POSTs (path contains "messages") are forwarded only when this returns
   * undefined. A string is refused locally, so a spent daily cap never reaches
   * the provider and is not retried as a 429.
   */
  admit?: () => string | undefined;
  /** Called once per forwarded model POST. */
  onForward?: () => void;
}

/** Headers not forwarded as-is: fetch sets its own framing. */
const DROP_REQUEST_HEADERS = new Set(["host", "content-length", "connection", "accept-encoding"]);
const DROP_RESPONSE_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection"]);

const servers = new Map<string, ProxyHandle>();

function headerObject(h: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of h) {
    out[k] = v;
  }
  return out;
}

/** A model call: one of these is what SandBase counts against the daily cap. */
function isModelPost(req: Request, url: URL): boolean {
  return req.method === "POST" && url.pathname.includes("messages");
}

/** Starts (or reuses) a proxy for `target`. */
export function startProxy(opts: ProxyOptions): ProxyHandle {
  const metered = Boolean(opts.admit || opts.onForward);
  const key = `${opts.target}|${opts.prune ? "prune" : "raw"}|${metered ? "count" : "plain"}`;
  const existing = servers.get(key);
  if (existing) return existing;

  const target = opts.target.replace(/\/$/, "");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 255, // model turns can be slow
    async fetch(req) {
      const inUrl = new URL(req.url);
      const outUrl = `${target}${inUrl.pathname}${inUrl.search}`;
      if (isModelPost(req, inUrl)) {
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

      let body: BodyInit | undefined;
      if (req.method !== "GET" && req.method !== "HEAD") {
        const raw = await req.text();
        if (opts.prune && raw) {
          try {
            const json = JSON.parse(raw);
            const { body: pruned, stats } = pruneMessages(json);
            if (stats.pruned) body = JSON.stringify(pruned);
            else body = raw;
          } catch {
            body = raw;
          }
        } else {
          body = raw;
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
      return new Response(upstream.body, { status: upstream.status, headers: outHeaders });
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
