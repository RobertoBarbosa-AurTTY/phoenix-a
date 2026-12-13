/**
 * /req: an HTTP request from the chat, and its answer as a message the model
 * also sees. Syntax:
 *
 *   /req [MÉTODO] <url> [-H "Nome: valor"]... [corpo]
 *
 * - a URL starting with "/" uses the last base (scheme://host:port) used in
 *   the same project;
 * - $VAR / ${VAR} expand from the environment (secrets given with the secrets
 *   popup live there), so tokens never pass through the chat;
 * - a body that looks like JSON is sent as application/json;
 * - plain `/req` repeats the project's last request.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface ReqSpec {
  method: string;
  url: string;
  headers: [string, string][];
  body?: string;
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/** Reads one token at `i` (quotes group, backslash escapes); returns it and where the next starts. */
function token(s: string, i: number): { text: string; next: number } | undefined {
  while (i < s.length && /\s/.test(s[i]!)) i++;
  if (i >= s.length) return undefined;
  let out = "";
  let quote: string | undefined;
  for (; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === quote) quote = undefined;
      else if (c === "\\" && quote === '"' && i + 1 < s.length) out += s[++i];
      else out += c;
    } else if (c === '"' || c === "'") quote = c;
    else if (/\s/.test(c)) break;
    else out += c;
  }
  return { text: out, next: i };
}

export function parseReq(input: string): ReqSpec | string {
  let i = 0;
  let t = token(input, i);
  if (!t) return "use: /req [MÉTODO] <url> [-H \"Nome: valor\"] [corpo]";
  let method = "";
  if (METHODS.includes(t.text.toUpperCase())) {
    method = t.text.toUpperCase();
    i = t.next;
    t = token(input, i);
    if (!t) return "falta a URL";
  }
  const url = t.text;
  i = t.next;
  const headers: [string, string][] = [];
  for (;;) {
    const h = token(input, i);
    if (!h || (h.text !== "-H" && h.text !== "--header")) break;
    const v = token(input, h.next);
    if (!v) return "falta o valor do -H";
    const m = v.text.match(/^([^:]+):\s*(.*)$/);
    if (!m) return `cabeçalho inválido: ${v.text} (use "Nome: valor")`;
    headers.push([m[1]!.trim(), m[2]!]);
    i = v.next;
  }
  const body = input.slice(i).trim() || undefined;
  return { method: method || (body ? "POST" : "GET"), url, headers, body };
}

/** $VAR and ${VAR} from `env`; unknown names stay as written (the error shows up in the answer). */
export function expandVars(s: string, env: Record<string, string | undefined> = process.env): string {
  return s.replace(/\$\{(\w+)\}|\$([A-Za-z_]\w*)/g, (all, a, b) => env[a ?? b] ?? all);
}

// ---- last base and last request, per project

const stateFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "req.json");
type ReqState = Record<string, { base?: string; last?: string }>;

function loadState(file: string): ReqState {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

export function rememberReq(cwd: string, raw: string, url: URL, file = stateFile): void {
  const s = loadState(file);
  s[cwd] = { base: url.origin, last: raw };
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(s, null, 2));
  } catch {
    // Only a convenience.
  }
}

export const lastReq = (cwd: string, file = stateFile) => loadState(file)[cwd]?.last;

/** The full URL: absolute as given, or "/path" on the project's last base. */
export function resolveUrl(raw: string, cwd: string, file = stateFile): URL | string {
  let text = raw;
  if (raw.startsWith("/")) {
    const base = loadState(file)[cwd]?.base;
    if (!base) return `ainda não sei o servidor deste projeto: use a URL completa uma vez (ex.: /req http://localhost:3000${raw})`;
    text = base + raw;
  } else if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/.test(raw)) {
    text = `http://${raw}`;
  }
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "só http:// e https://";
    return url;
  } catch {
    return `URL inválida: ${raw}`;
  }
}

// ---- sending

export interface ReqResult {
  status: number;
  statusText: string;
  ms: number;
  headers: [string, string][];
  body: string;
  bytes: number;
}

export async function sendReq(spec: ReqSpec, url: URL, timeoutMs = 30_000): Promise<ReqResult> {
  const headers = new Headers(spec.headers.map(([k, v]) => [k, expandVars(v)] as [string, string]));
  const body = spec.body === undefined ? undefined : expandVars(spec.body);
  if (body !== undefined && !headers.has("content-type") && /^\s*[[{]/.test(body)) headers.set("content-type", "application/json");
  const started = performance.now();
  const res = await fetch(url, { method: spec.method, headers, body, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  const buf = new Uint8Array(await res.arrayBuffer());
  return {
    status: res.status,
    statusText: res.statusText,
    ms: Math.round(performance.now() - started),
    headers: [...res.headers.entries()],
    body: new TextDecoder().decode(buf),
    bytes: buf.length,
  };
}

const SHOWN_HEADERS = ["content-type", "location", "set-cookie", "www-authenticate", "x-request-id", "retry-after"];

/** Pretty JSON when it parses; the text as it came otherwise. */
export function prettyBody(body: string, type = ""): { text: string; lang: string } {
  if (type.includes("json") || /^\s*[[{]/.test(body)) {
    try {
      return { text: JSON.stringify(JSON.parse(body), null, 2), lang: "json" };
    } catch {
      // Not JSON after all.
    }
  }
  return { text: body, lang: type.includes("html") ? "html" : type.includes("xml") ? "xml" : "" };
}

const size = (n: number) => (n >= 1024 ? `${(n / 1024).toFixed(1)} kB` : `${n} B`);

function clip(text: string, maxChars: number, maxLines: number): { text: string; cut: boolean } {
  let out = text;
  const lines = out.split("\n");
  if (lines.length > maxLines) out = lines.slice(0, maxLines).join("\n");
  if (out.length > maxChars) out = out.slice(0, maxChars);
  return { text: out, cut: out.length < text.length };
}

/** The chat message, and the shorter text the model gets with the next message. */
export function formatReq(spec: ReqSpec, url: URL, r: ReqResult): { markdown: string; context: string } {
  const type = r.headers.find(([k]) => k === "content-type")?.[1] ?? "";
  const ok = r.status < 400;
  const shown = r.headers.filter(([k]) => SHOWN_HEADERS.includes(k));
  const body = prettyBody(r.body, type);
  const view = clip(body.text, 6000, 60);
  const target = `${spec.method} ${url.pathname}${url.search}`;
  const lines = [
    `${ok ? "✓" : "✗"} **${target}** → **${r.status} ${r.statusText}** · ${r.ms} ms · ${size(r.bytes)} · ${url.host}`,
  ];
  if (shown.length) lines.push("", ...shown.map(([k, v]) => `- \`${k}: ${v}\``));
  if (r.body) lines.push("", "```" + body.lang, view.text, "```");
  if (view.cut) lines.push(`resposta cortada na tela: ${size(r.bytes)} no total`);
  const forModel = clip(body.text, 3000, 120);
  const context = [
    `[O usuário testou um endpoint com /req: ${spec.method} ${url.href}${spec.body ? ` com corpo ${clip(spec.body, 500, 20).text}` : ""}`,
    `→ ${r.status} ${r.statusText} em ${r.ms} ms.${shown.length ? ` Cabeçalhos: ${shown.map(([k, v]) => `${k}: ${v}`).join("; ")}.` : ""}`,
    r.body ? `Corpo${forModel.cut ? " (início)" : ""}:\n\`\`\`\n${forModel.text}\n\`\`\`]` : "Sem corpo.]",
  ].join("\n");
  return { markdown: lines.join("\n"), context };
}
