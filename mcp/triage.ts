// MCP "triage": offloads log reading to free NVIDIA models, so Claude only investigates what is new.
// - search_problems: semantic search in the Obsidian Problemas/ notes (nvidia/nemotron-3.5-embed-8b).
// - triage_log: groups errors by signature (local), classifies them (nvidia/nemotron-3.5-bolt-e4b) and checks the notes.
// If NVIDIA fails (or with local:true), classification falls back to local ollama (qwen3:4b-instruct, fits entirely in the GPU).
// Everything that leaves the machine goes through Phoenix A's redact() and the extra rules below first.
// Usage: deno run --node-modules-dir=none --allow-net=integrate.api.nvidia.com,localhost:11434 --allow-read --allow-write=~/.cache/triage --allow-env mcp/triage.ts
import { McpServer } from "npm:@modelcontextprotocol/sdk@1.17.4/server/mcp.js";
import { StdioServerTransport } from "npm:@modelcontextprotocol/sdk@1.17.4/server/stdio.js";
import { z } from "npm:zod@3.25.76";
import { join } from "jsr:@std/path@1.1.2";
import { redact } from "../src/lib/redact.ts";

const HOME = Deno.env.get("HOME")!;
// The user's own notes folder (its name and the fields read from the notes are the user's, not phx's).
const NOTES = Deno.env.get("TRIAGE_NOTES") ?? join(HOME, "Obsidian Vault/Claude/Problemas");
const CACHE = join(HOME, ".cache/triage");
const INDEX = join(CACHE, "index.json");
const USAGE = join(CACHE, "usage.jsonl"); // one line per triage; Phoenix A sums the day in the status bar
const DUMP = Deno.env.get("TRIAGE_DUMP"); // if set, writes everything sent to NVIDIA here (audit)
const API = "https://integrate.api.nvidia.com/v1";
const EMBED = Deno.env.get("TRIAGE_EMBED") ?? "nvidia/nemotron-3.5-embed-8b";
const CHAT = Deno.env.get("TRIAGE_MODEL") ?? "nvidia/nemotron-3.5-bolt-e4b";
const LOCAL = Deno.env.get("TRIAGE_LOCAL_URL") ?? "http://localhost:11434/v1"; // ollama, OpenAI format
const LOCAL_MODEL = Deno.env.get("TRIAGE_LOCAL_MODEL") ?? "qwen3:4b-instruct";
const THRESHOLD = 0.5; // similarity from which the note probably covers the same error

function apiKey(): string {
  const env = Deno.env.get("NVIDIA_API_KEY");
  if (env) return env;
  const t = Deno.readTextFileSync(join(HOME, ".config/triage/env"));
  const m = t.match(/^NVIDIA_API_KEY=(.+)$/m);
  if (!m) throw new Error("NVIDIA_API_KEY missing in ~/.config/triage/env");
  return m[1]!.trim();
}

// redact() covers secrets and personal data; these rules cover what is internal to the company.
const EXTRA_RULES: [RegExp, string][] = [
  [/\bnvapi-[\w-]{20,}/g, "‹KEY›"],
  [/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, "‹IP›"],
  [/\b(\w*(?:password|passwd|secret|senha|token|api_?key)\w*\s*[:=]\s*)["']?[^\s"',;‹]{3,}["']?/gi, "$1‹SECRET›"], // ORACLE_PASSWORD=…
  [/\b(?:\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})\b/g, "‹DOC›"], // unmasked CPF/CNPJ
  [/\b\d{44}\b/g, "‹NFE_KEY›"],
  [/(\/home\/|\/mnt\/c\/Users\/)[^/\s]+/g, "$1‹USER›"],
];

// Local terms (names of people, domains and company systems), one per line; outside the repo, which is public.
// Each line is a case-insensitive regex; the term becomes ‹INTERNAL›. Lines with # are comments.
const LOCAL_TERMS: RegExp[] = (() => {
  try {
    return Deno.readTextFileSync(join(HOME, ".config/triage/mask.txt")).split("\n").map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#")).map((l) => new RegExp(`[\\w.*-]*(?:${l})[\\w.-]*`, "gi"));
  } catch {
    return [];
  }
})();

function mask(text: string, project?: string): string {
  let out = redact(text, project ?? NOTES).text;
  for (const [re, to] of EXTRA_RULES) out = out.replace(re, to);
  for (const re of LOCAL_TERMS) out = out.replace(re, "‹INTERNAL›");
  return out;
}

async function nvidia(route: string, body: unknown): Promise<any> {
  if (DUMP) await Deno.writeTextFile(DUMP, JSON.stringify({ route, body }) + "\n", { append: true });
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`${API}/${route}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey()}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (r.ok) return await r.json();
    const error = `${r.status} ${(await r.text()).slice(0, 200)}`;
    if (attempt >= 3 || ![429, 500, 502, 503, 504].includes(r.status)) throw new Error(`NVIDIA ${route}: ${error}`);
    await new Promise((ok) => setTimeout(ok, 1000 * attempt));
  }
}

async function vectors(texts: string[], type: "query" | "passage"): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 16) {
    const d = await nvidia("embeddings", { model: EMBED, input: texts.slice(i, i + 16), input_type: type, encoding_format: "float" });
    out.push(...d.data.map((x: { embedding: number[] }) => x.embedding));
  }
  return out;
}

const cos = (a: number[], b: number[]) => {
  let p = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) (p += a[i]! * b[i]!), (na += a[i]! ** 2), (nb += b[i]! ** 2);
  return p / Math.sqrt(na * nb);
};

// ---------- notes index ----------

type Note = { mtime: number; vector: number[] };
type Index = Record<string, Note>;

/** The note excerpt that identifies the problem: title, errors, keywords, symptom and cause. */
function noteSummary(name: string, md: string): string {
  const field = (k: string) => md.match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1] ?? "";
  const body = md.replace(/^---[\s\S]*?\n---\n/, "").split(/\n## /)[0]!;
  // "erros" and "palavras" are frontmatter fields of the user's own notes: read as they are.
  return [name.replace(/\.md$/, ""), field("erros"), field("palavras"), body].join("\n").slice(0, 3000);
}

async function index(): Promise<Index> {
  const current: Index = JSON.parse(await Deno.readTextFile(INDEX).catch(() => "{}"));
  const fresh: { name: string; mtime: number; text: string }[] = [];
  const seen = new Set<string>();
  for await (const e of Deno.readDir(NOTES)) {
    if (!e.isFile || !e.name.endsWith(".md")) continue;
    seen.add(e.name);
    const mtime = (await Deno.stat(join(NOTES, e.name))).mtime?.getTime() ?? 0;
    if (current[e.name]?.mtime === mtime) continue;
    fresh.push({ name: e.name, mtime, text: mask(noteSummary(e.name, await Deno.readTextFile(join(NOTES, e.name)))) });
  }
  let changed = Object.keys(current).some((n) => !seen.has(n));
  for (const n of Object.keys(current)) if (!seen.has(n)) delete current[n];
  if (fresh.length) {
    const vs = await vectors(fresh.map((n) => n.text), "passage");
    fresh.forEach((n, i) => (current[n.name] = { mtime: n.mtime, vector: vs[i]! }));
    changed = true;
  }
  if (changed) {
    await Deno.mkdir(CACHE, { recursive: true });
    await Deno.writeTextFile(INDEX, JSON.stringify(current));
  }
  return current;
}

/** Cause and solution of the note, read from disk (they do not leave the machine). */
async function solution(name: string): Promise<string> {
  const md = await Deno.readTextFile(join(NOTES, name));
  // The note's own labels (status, **Causa**, **Solução**, **Decisão**) are the user's: read as they are.
  const status = md.match(/^status:\s*(.*)$/m)?.[1] ?? "?";
  const pick = (k: string) => md.match(new RegExp(`\\*\\*${k}[^*]*:\\*\\*\\s*([\\s\\S]*?)(?=\\n\\*\\*|\\n## |$)`))?.[1]?.trim();
  const parts = [pick("Causa"), pick("Solução") ?? pick("Decisão")].filter(Boolean);
  return `status: ${status}\n${parts.join("\n").slice(0, 1200)}`;
}

async function search(errors: string[], limit: number) {
  const idx = await index();
  const names = Object.keys(idx);
  const qs = await vectors(errors.map((e) => mask(e).slice(0, 3000)), "query");
  return qs.map((q) =>
    names.map((n) => ({ note: n.replace(/\.md$/, ""), file: n, score: cos(q, idx[n]!.vector) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  );
}

// ---------- local log grouping ----------

// "erro" matches Portuguese log lines too.
const ERROR = /\b(\w*error|erro|\w*exception|uncaught|fatal|fail(ed|ure)?|panic|traceback|ORA-\d+|ER_[A-Z_]+|status(Code)?[ =:]+[45]\d\d|\b[45]\d\d (Bad|Unprocessable|Internal|Not Found|Unauthorized|Forbidden))\b/i;
const CONTINUATION = /^\s+(at |\.\.\.|[\w$.]+@|File "|\^|~)|^\s{2,}\S|^Caused by|^\s*}\s*$/;

type Group = { signature: string; count: number; sample: string; source?: string };

function group(log: string): Group[] {
  const blocks: string[] = [];
  for (const line of log.split("\n")) {
    if (blocks.length && CONTINUATION.test(line)) blocks[blocks.length - 1] += "\n" + line;
    else blocks.push(line);
  }
  const groups = new Map<string, Group>();
  for (const b of blocks) {
    if (!ERROR.test(b)) continue;
    const first = b.split("\n")[0]!
      .replace(/^\S*\d{4}-\d\d-\d\d[T ][\d:.,]+Z?\S*\s*/, "") // timestamp
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, "‹uuid›")
      .replace(/\b[0-9a-f]{12,}\b/gi, "‹hex›")
      .replace(/(["'])[^"']{20,}\1/g, "$1…$1")
      .replace(/\d+/g, "N")
      .trim();
    const source = b.match(/(?:file:\/\/)?\/?(?:app\/)?(src\/[\w./-]+\.\w+:\d+)/)?.[1];
    const signature = `${first.slice(0, 200)}${source ? " @ " + source : ""}`;
    const g = groups.get(signature);
    if (g) g.count++;
    else groups.set(signature, { signature, count: 1, sample: b.split("\n").slice(0, 8).join("\n").slice(0, 1500), source });
  }
  return [...groups.values()].sort((a, b) => b.count - a.count);
}

type Labels = Record<number, { severity: string; noise: boolean; summary: string }>;

async function classify(groups: Group[], localOnly: boolean): Promise<{ labels: Labels; via: string }> {
  const list = groups.map((g, i) => `#${i + 1} (${g.count}x)\n${g.sample}`).join("\n\n");
  const prompt =
    "You triage backend logs. For each numbered error, reply with ONLY a JSON array: " +
    '[{"id":1,"severity":"critical|high|medium|low","noise":false,"summary":"up to 12 words, in the user\'s language"}]. ' +
    "noise=true ONLY for what needs no action: client-side timeout, 404 for a route that does not exist, health check. " +
    "An error returned by an external API we call (4xx/5xx from a marketplace, bank, SEFAZ) is NOT noise.\n\n" + list;
  const body = { temperature: 0, max_tokens: 2000, messages: [{ role: "user", content: prompt }] };
  let d, via;
  try {
    if (localOnly) throw new Error("local requested");
    d = await nvidia("chat/completions", { ...body, model: CHAT });
    via = CHAT;
  } catch (e) {
    if (!localOnly) console.error(e);
    const r = await fetch(`${LOCAL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, model: LOCAL_MODEL }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!r.ok) throw new Error(`ollama: ${r.status} ${(await r.text()).slice(0, 200)}`);
    d = await r.json();
    via = `${LOCAL_MODEL} (local)`;
  }
  const txt: string = d.choices?.[0]?.message?.content ?? "";
  const json = txt.match(/\[[\s\S]*\]/)?.[0];
  const labels: Labels = {};
  if (json) for (const x of JSON.parse(json)) labels[Number(x.id)] = { severity: String(x.severity), noise: !!x.noise, summary: String(x.summary ?? "") };
  return { labels, via };
}

// ---------- server ----------

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const server = new McpServer({ name: "triage", version: "0.1.0" });

server.registerTool(
  "search_problems",
  {
    description:
      "Before investigating a log error, check whether it was already solved: searches by meaning in the Obsidian Problemas/ notes " +
      `and returns the closest notes, with cause and solution. Score >= ${THRESHOLD} = probably the same problem. The text is masked (LGPD) before leaving the machine.`,
    inputSchema: {
      error: z.string().describe("error message or log excerpt"),
      limit: z.number().int().min(1).max(10).optional().describe("how many notes to return (default 3)"),
    },
  },
  async ({ error, limit }) => {
    const [res] = await search([error], limit ?? 3);
    const lines = await Promise.all(res!.map(async (r) =>
      `${r.score >= THRESHOLD ? "✅" : "·"} ${r.score.toFixed(2)}  [[${r.note}]]` + (r.score >= THRESHOLD ? `\n${await solution(r.file)}` : "")
    ));
    return text(lines.join("\n\n"));
  },
);

server.registerTool(
  "triage_log",
  {
    description:
      "Use instead of reading a big log: groups the errors by signature (locally), rates severity and noise with a free NVIDIA model " +
      "and says which ones already have a note in Problemas/. Returns a short list; investigate only the new and relevant groups. " +
      "Pass the log text or a file path. The text is masked (LGPD) before leaving the machine.",
    inputSchema: {
      log: z.string().optional().describe("log text"),
      file: z.string().optional().describe("absolute path of a log file (reads the last 5000 lines)"),
      project: z.string().optional().describe("project directory, to also mask the values of its .env"),
      local: z.boolean().optional().describe("true = nothing leaves the machine: classifies on local ollama and skips the notes lookup"),
    },
  },
  async ({ log, file, project, local }) => {
    let raw = log ?? "";
    if (file) raw = (await Deno.readTextFile(file)).split("\n").slice(-5000).join("\n");
    if (!raw.trim()) return text("pass `log` or `file`");
    const groups = group(mask(raw, project)).slice(0, 30); // mask first: neither NVIDIA nor Claude sees the data
    if (!groups.length) return text("no errors found in the log");
    const [{ labels, via }, notes] = await Promise.all([
      classify(groups, !!local).catch((e) => (console.error(e), { labels: {} as Labels, via: "none (NVIDIA and ollama failed)" })),
      local ? [] : search(groups.map((g) => g.sample), 1).catch((e) => (console.error(e), [] as Awaited<ReturnType<typeof search>>)),
    ]);
    const order = ["critical", "high", "medium", "low"];
    const lines = groups.map((g, i) => {
      const r = labels[i + 1];
      const n = notes[i]?.[0];
      return {
        weight: r?.noise ? 9 : order.indexOf(r?.severity ?? "") === -1 ? 5 : order.indexOf(r!.severity),
        text: `#${i + 1} ${r ? (r.noise ? "noise" : r.severity) : "?"} · ${g.count}x · ${r?.summary ?? ""}\n` +
          `   ${g.signature.slice(0, 160)}\n` +
          (local ? "" : n && n.score >= THRESHOLD ? `   ✅ already known: [[${n.note}]] (${n.score.toFixed(2)})` : "   🆕 no note"),
      };
    });
    lines.sort((a, b) => a.weight - b.weight);
    const total = groups.reduce((s, g) => s + g.count, 0);
    const output =
      `${total} errors in ${groups.length} groups (${raw.split("\n").length} lines read outside Claude) · classified by ${via}` +
        (local ? " · notes lookup skipped (local)" : "") + ".\n\n" +
        lines.map((l) => l.text).join("\n") +
        "\n\nTo see a whole group, ask for the log excerpt; for a known one, read the note with search_problems.";
    await Deno.mkdir(CACHE, { recursive: true });
    await Deno.writeTextFile(USAGE, JSON.stringify({ at: new Date().toISOString(), via, read: raw.length, returned: output.length }) + "\n", { append: true })
      .catch((e) => console.error(e));
    return text(output);
  },
);

if (import.meta.main) await server.connect(new StdioServerTransport());

export { group, index, mask, search };
