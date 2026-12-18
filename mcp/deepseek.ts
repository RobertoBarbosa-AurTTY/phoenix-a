// MCP "deepseek": Claude (the orchestrator) offloads text-only tasks to SandBase's free DeepSeek.
// - summarize_document (key A): documentation, summaries and classifications.
// - extract (key B): information extraction and auxiliary tasks.
// Each SandBase free key has 200 requests per UTC day; key A is the same one used by Phoenix A's `free` tabs,
// so its quota is shared with them (SandBase refuses with 429 when it runs out).
// Files are read here, outside Claude, and everything that leaves the machine goes through triage's mask().
// - delegate_code: runs DeepClaude (claude -p on paid DeepSeek) in a copy of the repository (git worktree), runs the test
//   and returns a patch; apply_delegation / discard_delegation decide whether it enters the user's folder.
// Usage: deno run --node-modules-dir=none --allow-net=api.sandbase.ai --allow-read --allow-write=~/.cache/deepseek --allow-env --allow-run=claude,git,sh mcp/deepseek.ts
import { McpServer } from "npm:@modelcontextprotocol/sdk@1.17.4/server/mcp.js";
import { StdioServerTransport } from "npm:@modelcontextprotocol/sdk@1.17.4/server/stdio.js";
import { z } from "npm:zod@3.25.76";
import { join } from "jsr:@std/path@1.1.2";
import { mask } from "./triage.ts";

const HOME = Deno.env.get("HOME")!;
const CONFIG = join(HOME, ".config/phoenix-a");
const CACHE = join(HOME, ".cache/deepseek");
const USAGE = join(CACHE, "usage.jsonl"); // one line per call: at, key (A, B or paid), status, tokens, cost, duration and the masked request; read by ctrl+d and by Phoenix A's /trace
const DELEGATIONS = join(CACHE, "delegations.jsonl"); // one event per line in each delegation's lifecycle (created, applied, discarded); read by ctrl+d
const API = "https://api.sandbase.ai/v1/messages";
const MODEL = Deno.env.get("DEEPSEEK_MCP_MODEL") ?? "deepseek/deepseek-v4.1-flash:free";
const LIMIT = 200;

type Key = "A" | "B";
const KEY_FILE: Record<Key, string> = { A: "sandbase.key", B: "sandbase-b.key" };

function apiKey(c: Key): string {
  const path = join(CONFIG, KEY_FILE[c]);
  try {
    const k = Deno.readTextFileSync(path).trim();
    if (k) return k;
  } catch { /* falls through to the error below */ }
  throw new Error(
    `key ${c} missing at ${path}. Save it from a terminal: read -rsp 'key ${c}: ' K && printf '%s\\n' "$K" > ${path} && chmod 600 ${path} && unset K`,
  );
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

/** Calls of this key today (UTC day, which is when SandBase resets), counted by this MCP. */
async function usedToday(c: Key): Promise<number> {
  const t = await Deno.readTextFile(USAGE).catch(() => "");
  const day = todayUtc();
  return t.split("\n").filter((l) => l.includes(`"key":"${c}"`) && l.includes(`"at":"${day}`)).length;
}

const resetsAt = () => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1))
    .toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
};

const OTHER: Record<Key, Key> = { A: "B", B: "A" };

/** Quota exhausted or rate refused (429): it is the only error that justifies trying the other key. */
class QuotaError extends Error {}

/** Tries the requested key; if its quota ran out, tries the other one before giving up (and only then does Claude do it alone). */
async function withFallback(c: Key, attempt: (c: Key) => Promise<string>): Promise<{ output: string; key: Key }> {
  try {
    return { output: await attempt(c), key: c };
  } catch (e) {
    if (!(e instanceof QuotaError)) throw e;
    try {
      return { output: await attempt(OTHER[c]), key: OTHER[c] };
    } catch (e2) {
      if (e2 instanceof QuotaError) throw new Error(`${e.message}; key ${OTHER[c]} too: ${e2.message}`);
      throw e2;
    }
  }
}

// A/B response cache: the same request (with files already read and masked) does not spend another call for 24 h.
const RESPONSES = join(CACHE, "responses");
const CACHE_TTL_MS = 24 * 3600_000;

async function hashRequest(system: string, request: string, maxTokens: number): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${system}\0${maxTokens}\0${request}`));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function readCache(h: string, now = Date.now()): Promise<string | undefined> {
  const d = await Deno.readTextFile(join(RESPONSES, `${h}.json`)).then(JSON.parse, () => undefined) as { at: number; text: string } | undefined;
  return d && now - d.at < CACHE_TTL_MS ? d.text : undefined;
}

async function writeCache(h: string, text: string) {
  await Deno.mkdir(RESPONSES, { recursive: true });
  await Deno.writeTextFile(join(RESPONSES, `${h}.json`), JSON.stringify({ at: Date.now(), text }));
}

type Line = Record<string, unknown>;
const jsonLines = (t: string): Line[] => t.split("\n").filter(Boolean).flatMap((l) => {
  try {
    return [JSON.parse(l) as Line];
  } catch {
    return [];
  }
});

/** Warning to the orchestrator when the day is leaning more toward the paid key than the free ones (A and B). */
function usageWarning(usage: Line[], now = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  const today = usage.filter((l) => String(l.at).startsWith(day));
  const paid = today.filter((l) => l.key === "paid").length;
  const free = today.filter((l) => l.key === "A" || l.key === "B").length;
  if (paid < 3 || free >= paid) return "";
  return `⚠ Usage today: ${paid} paid calls against ${free} free (A/B). Use summarize_document and extract to read, summarize and gather context before spending credit.`;
}

const PRO_WINDOW_MS = 2 * 3600_000;
const PRO_FREE = Deno.env.get("DEEPSEEK_MCP_PRO_FREE") === "1";

/** Flash failures in this project in the last 2 h: no answer, no change, or a test that did not pass. */
function flashFailures(events: Line[], project: string, now = Date.now()): number {
  return events.filter((e) =>
    e.level === "flash" && e.project === project && now - Date.parse(String(e.at)) < PRO_WINDOW_MS &&
    (e.event === "failed" || e.event === "empty" || (e.event === "created" && typeof e.test === "number" && e.test !== 0))
  ).length;
}

type Tokens = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };

/** How much of the request (already masked) stays in the usage log, for /trace to show what was requested. */
const REQUEST_IN_LOG = 300;

async function logUsage(
  c: Key | "paid",
  status: number,
  u: Tokens = {},
  extra: { model?: string; cost?: number; request?: string; ms?: number; id?: string } = {},
) {
  await Deno.mkdir(CACHE, { recursive: true });
  const { request, ...rest } = extra;
  const line = {
    at: new Date().toISOString(), key: c, status, ...rest, ...(request ? { request: request.slice(0, REQUEST_IN_LOG) } : {}),
    tokens_in: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), tokens_out: u.output_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0,
  };
  await Deno.writeTextFile(USAGE, JSON.stringify(line) + "\n", { append: true });
}

type DelegationEvent = {
  id: string;
  event: "created" | "empty" | "failed" | "applied" | "discarded";
  level?: "flash" | "pro";
  project?: string;
  /** Exit code of the test run by this MCP; absent when no test was given. */
  test?: number;
  turns?: number;
  cost?: number;
  files?: number;
};

async function logDelegation(e: DelegationEvent) {
  await Deno.mkdir(CACHE, { recursive: true });
  await Deno.writeTextFile(DELEGATIONS, JSON.stringify({ at: new Date().toISOString(), ...e }) + "\n", { append: true });
}

async function call(c: Key, system: string, request: string, maxTokens: number): Promise<string> {
  if ((await usedToday(c)) >= LIMIT) throw new QuotaError(`key ${c} quota exhausted (${LIMIT}/${LIMIT}); resets at ${resetsAt()}`);
  const k = apiKey(c);
  const t0 = Date.now();
  const r = await fetch(API, {
    method: "POST",
    headers: { "x-api-key": k, Authorization: `Bearer ${k}`, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: request }] }),
    signal: AbortSignal.timeout(180_000),
  });
  const trace = () => ({ model: MODEL, request, ms: Date.now() - t0 });
  if (!r.ok) await logUsage(c, r.status, {}, trace()).catch((e) => console.error(e));
  if (r.status === 429) throw new QuotaError(`SandBase refused on quota/rate (429) for key ${c}; the daily quota resets at ${resetsAt()}`);
  if (!r.ok) throw new Error(`SandBase ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const d = await r.json().catch(() => ({}));
  await logUsage(c, r.status, d.usage, trace()).catch((e) => console.error(e));
  return (d.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("").trim();
}

/** Joins the text and files (read here) and masks before leaving the machine. */
async function buildRequest(task: string, text?: string, files?: string[], project?: string): Promise<string> {
  const parts = [`TASK:\n${task}`];
  if (text) parts.push(`TEXT:\n${text}`);
  for (const a of files ?? []) {
    const content = await Deno.readTextFile(a);
    parts.push(`FILE ${a.replace(/^.*\/(?=[^/]+\/[^/]+$)/, "…/")}:\n${content.slice(0, 200_000)}`);
  }
  return mask(parts.join("\n\n"), project);
}

const SYSTEM_A =
  "You are a software documentation assistant. Reply in the user's language, directly, in Markdown. " +
  "Do only the task asked, with no introduction or conclusion. Terms like ‹SECRET›, ‹IP› and ‹INTERNAL› are masked data: keep them as they are.";
const SYSTEM_B =
  "You extract information from text and code. Return only what was asked, in the format asked (JSON, table or list), " +
  "with no comments. If something is not in the text, say it is not; do not make it up. " +
  "Terms like ‹SECRET›, ‹IP› and ‹INTERNAL› are masked data: keep them as they are.";

const reply = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const input = {
  task: z.string().describe("what to do, with the desired output format"),
  text: z.string().optional().describe("input text (prefer `files` so the content does not go through Claude)"),
  files: z.array(z.string()).optional().describe("absolute paths read by this MCP, outside Claude"),
  project: z.string().optional().describe("project directory, to also mask the values of its .env"),
  max_tokens: z.number().int().min(100).max(8000).optional().describe("maximum length of the answer (default 3000)"),
};

function tool(c: Key, system: string) {
  return async ({ task, text, files, project, max_tokens }: {
    task: string;
    text?: string;
    files?: string[];
    project?: string;
    max_tokens?: number;
  }) => {
    try {
      const request = await buildRequest(task, text, files, project);
      const max = max_tokens ?? 3000;
      const h = await hashRequest(system, request, max);
      const cached = await readCache(h);
      if (cached !== undefined) return reply(`${cached}\n\n— cached answer (same request in the last 24 h): no call spent`);
      const { output, key: used } = await withFallback(c, (k) => call(k, system, request, max));
      await writeCache(h, output).catch((e) => console.error(e));
      const swap = used !== c ? ` (key ${c} ran out, used ${used})` : "";
      return reply(`${output}\n\n— DeepSeek Flash free · key ${used}${swap} · ${await usedToday(used)}/${LIMIT} today (counted by this MCP)`);
    } catch (e) {
      return { ...reply(`error: ${(e as Error).message}. Do the task yourself or ask the user.`), isError: true };
    }
  };
}

const server = new McpServer({ name: "deepseek", version: "0.1.0" });

server.registerTool(
  "summarize_document",
  {
    description:
      "Offloads text-only tasks to free DeepSeek (key A, 200/day): writing documentation, README, docstrings, " +
      "summaries of code/logs/diffs and classifications. Use it instead of spending Claude on that; review the result before applying it. " +
      "Pass files by path so the content does not go through Claude. Everything is masked (LGPD) before leaving the machine.",
    inputSchema: input,
  },
  tool("A", SYSTEM_A),
);

server.registerTool(
  "extract",
  {
    description:
      "Offloads information extraction and helper tasks to free DeepSeek (key B, 200/day): listing fields, " +
      "endpoints, tables, dependencies, building JSON/CSV from text or code, comparing lists. " +
      "Pass files by path so the content does not go through Claude. Everything is masked (LGPD) before leaving the machine.",
    inputSchema: input,
  },
  tool("B", SYSTEM_B),
);

// ---------- delegate_code: DeepClaude (Claude Code running on paid DeepSeek) edits a COPY of the repository ----------
// The executor works in a temporary git worktree based on the folder's current state (with uncommitted
// changes and new files). This MCP runs the test there itself and stores the result as a patch:
// the user's folder only changes when the orchestrator calls apply_delegation.

const DEEPSEEK_API = "https://api.deepseek.com/anthropic";
const LEVEL = { flash: "deepseek-flash", pro: "deepseek-v4-pro" } as const;
// USD per 1M tokens at peak (src/providers/deepseek.ts); off-peak costs half.
const PRICE = { flash: { hit: 0.006, miss: 0.3, out: 1.2 }, pro: { hit: 0.044, miss: 1.32, out: 3.96 } } as const;
// The executor edits files and runs tests/checks; commit, push and reading .env are blocked.
const ALLOWED = [
  "Read", "Edit", "Write", "Glob", "Grep",
  "Bash(deno test:*)", "Bash(deno check:*)", "Bash(deno lint:*)", "Bash(deno fmt:*)",
  "Bash(bun test:*)", "Bash(bunx tsc:*)", "Bash(npx tsc:*)", "Bash(npm test:*)", "Bash(npm run test:*)",
  "Bash(pytest:*)", "Bash(python3 -m pytest:*)", "Bash(git diff:*)", "Bash(git status:*)", "Bash(ls:*)",
];
const DENIED = [
  "Read(./.env)", "Read(./.env.*)", "Read(**/.env)", "Read(**/.env.*)",
  "Bash(git commit:*)", "Bash(git push:*)", "Bash(git reset:*)", "Bash(git checkout:*)", "Bash(rm:*)",
  "Agent", "Task", "WebFetch", "WebSearch",
];
const EXECUTOR =
  "You are an EXECUTOR called by the orchestrator (another agent), which already agreed on this task with the user. " +
  "Apply the requested change directly, without asking for confirmation: no human is reading this session. " +
  "Work only inside the current directory. Touch only what the task asks, run the given test or check and finish with: " +
  "files changed, test result and any doubt or risk. If the task requires an architecture decision or business rule " +
  "that is not described, do NOT make it up: stop and explain what is missing. Do not commit or push.";

const WORK = join(CACHE, "work"); // temporary worktrees, one per delegation
const PATCHES = join(CACHE, "patches"); // <id>.patch + <id>.json, until applied or discarded
// Installed dependencies not tracked by git: in the worktree they become links to the repository's, so the test can run.
const DEPENDENCIES = ["node_modules", ".venv", "venv", "vendor"];
const DIFF_IN_REPLY = 30_000; // a larger diff stays only in the patch file
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

async function gitCmd(cwd: string, ...args: string[]): Promise<{ ok: boolean; output: string; error: string }> {
  const r = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "piped" }).output().catch(() => undefined);
  return { ok: !!r?.success, output: r ? dec(r.stdout).trim() : "", error: r ? dec(r.stderr).trim() : "git not found" };
}
const git = async (cwd: string, ...args: string[]) => (await gitCmd(cwd, ...args)).output;

/** Runs the test command with sh, with a timeout, and returns the real exit code. */
async function runTest(cwd: string, command: string): Promise<{ code: number; output: string; seconds: number }> {
  const t0 = Date.now();
  const proc = new Deno.Command("sh", { args: ["-c", command], cwd, stdin: "null", stdout: "piped", stderr: "piped" }).spawn();
  const timer = setTimeout(() => proc.kill("SIGKILL"), 10 * 60_000);
  const out = await proc.output();
  clearTimeout(timer);
  return { code: out.code, output: `${dec(out.stdout)}${dec(out.stderr)}`.trim(), seconds: Math.round((Date.now() - t0) / 1000) };
}

const lastLines = (t: string, n: number) => t.split("\n").slice(-n).join("\n");

/** Creates the worktree with the folder's current state; returns where it is and the diff's base commit. */
async function prepareCopy(root: string, id: string): Promise<{ copy: string; base: string; linked: string[] }> {
  const head = await gitCmd(root, "rev-parse", "HEAD");
  if (!head.ok) throw new Error("the repository needs at least one commit");
  // stash create stores tracked changes in a commit without touching the folder or the stash list.
  const base0 = (await git(root, "stash", "create")) || head.output;
  const copy = join(WORK, id);
  await Deno.mkdir(WORK, { recursive: true });
  const add = await gitCmd(root, "worktree", "add", "--detach", copy, base0);
  if (!add.ok) throw new Error(`git worktree add failed: ${add.error.slice(0, 300)}`);
  // New untracked files go too, in a copy-only commit (no ref: git gc cleans it up later).
  const untracked = (await git(root, "ls-files", "--others", "--exclude-standard", "-z")).split("\0").filter(Boolean);
  for (const f of untracked) {
    const dest = join(copy, f);
    await Deno.mkdir(join(dest, ".."), { recursive: true });
    await Deno.copyFile(join(root, f), dest).catch(() => {});
  }
  let base = base0;
  if (untracked.length) {
    await gitCmd(copy, "add", "-A");
    const c = await gitCmd(copy, "-c", "user.name=phx", "-c", "user.email=phx@localhost", "commit", "-q", "--no-verify", "-m", "base");
    if (c.ok) base = await git(copy, "rev-parse", "HEAD");
  }
  const linked: string[] = [];
  for (const d of DEPENDENCIES) {
    const source = join(root, d);
    if (await Deno.stat(source).then((s) => s.isDirectory, () => false)) {
      // Deno.symlink requires full --allow-write; the system's ln does not.
      const ln = await new Deno.Command("sh", { args: ["-c", 'ln -s "$1" "$2"', "ln", source, join(copy, d)], stderr: "null" }).output();
      if (ln.success) linked.push(d);
    }
  }
  return { copy, base, linked };
}

async function removeCopy(root: string, copy: string) {
  await gitCmd(root, "worktree", "remove", "--force", copy);
  await Deno.remove(copy, { recursive: true }).catch(() => {});
  await gitCmd(root, "worktree", "prune");
}

server.registerTool(
  "delegate_code",
  {
    description:
      "Delegates well-scoped code work to DeepClaude (Claude Code running on DeepSeek, paid API, much cheaper than Claude): " +
      "unit tests, simple debugging, fixing an isolated error, a small and well-specified feature. It edits a COPY of the " +
      "repository (git worktree with the folder's current state); this MCP runs the `test` in the copy and returns the real exit code and the diff. " +
      "The user's folder only changes with apply_delegation. Use it only after the user approved the change. " +
      "Describe the task as for a junior dev: files, what to change and done criteria; always pass the test command. " +
      "Do not use it for architecture or complex business rules.",
    inputSchema: {
      task: z.string().describe("the complete, scoped request: files, change and done criteria"),
      directory: z.string().describe("absolute path of the repository (or of a folder inside it) where it works"),
      test: z.string().optional().describe("command that proves the change (e.g. bun test src/x.test.ts); runs in the copy, from `directory`"),
      context: z.string().min(40).describe(
        "context already gathered with `extract` (free): files and lines involved, signatures, call sites, conventions. " +
          "Without it the executor pays to explore the repository; gather it first with extract.",
      ),
      level: z.enum(["flash", "pro"]).optional().describe("flash (default, cheap) or pro; pro is only accepted after 2 flash failures in this project"),
    },
  },
  async ({ task, directory, test, context, level }) => {
    const n = level ?? "flash";
    let k: string;
    try {
      k = Deno.readTextFileSync(join(CONFIG, "deepseek.key")).trim();
    } catch {
      return { ...reply("error: no DeepSeek key in ~/.config/phoenix-a/deepseek.key (use /deepseek in Phoenix A)."), isError: true };
    }
    const top = await gitCmd(directory, "rev-parse", "--show-toplevel");
    if (!top.ok) return { ...reply(`error: ${directory} is not a git repository; do the task yourself.`), isError: true };
    const root = top.output;
    const sub = directory.slice(root.length).replace(/^\/+/, "");
    const id = `${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`;
    const project = root.split("/").pop() ?? root;
    if (n === "pro" && !PRO_FREE) {
      const failures = flashFailures(jsonLines(await Deno.readTextFile(DELEGATIONS).catch(() => "")), project);
      if (failures < 2) {
        return {
          ...reply(`error: the pro level only kicks in after 2 flash failures in this project in the last 2 h (there were ${failures}). Delegate with level "flash" and, if it fails, resend with the error.`),
          isError: true,
        };
      }
    }
    const t0 = Date.now();
    let copy = "";
    try {
      const prep = await prepareCopy(root, id);
      copy = prep.copy;
      const workDir = join(copy, sub);
      // The task cites paths in the real folder: in the copy they point to the worktree.
      const inCopy = (t: string) => t.replaceAll(root, copy);
      const env = {
        ANTHROPIC_BASE_URL: DEEPSEEK_API,
        ANTHROPIC_AUTH_TOKEN: k,
        ANTHROPIC_MODEL: LEVEL[n],
        ANTHROPIC_DEFAULT_OPUS_MODEL: LEVEL[n],
        ANTHROPIC_DEFAULT_SONNET_MODEL: LEVEL[n],
        ANTHROPIC_DEFAULT_HAIKU_MODEL: LEVEL[n],
        CLAUDE_CODE_SUBAGENT_MODEL: LEVEL[n],
        ANTHROPIC_API_KEY: "",
      };
      const base = `${inCopy(task)}\n\nCONTEXT (gathered by the orchestrator):\n${inCopy(context)}`;
      const request = test ? `${base}\n\nTest command: ${inCopy(test)}` : base;
      const args = [
        "-p", request,
        "--model", LEVEL[n],
        "--output-format", "json",
        "--permission-mode", "acceptEdits",
        "--strict-mcp-config", // no MCP servers: neither this one (recursion) nor the others
        "--settings", JSON.stringify({ disableAllHooks: true }), // no memory/handoff hooks for the executor session
        "--append-system-prompt", EXECUTOR,
        "--allowedTools", ...ALLOWED,
        "--disallowedTools", ...DENIED,
      ];
      const proc = new Deno.Command("claude", { args, cwd: workDir, env, stdin: "null", stdout: "piped", stderr: "piped" }).spawn();
      const timer = setTimeout(() => proc.kill("SIGTERM"), 20 * 60_000);
      const out = await proc.output();
      clearTimeout(timer);
      const raw = dec(out.stdout);
      let d: { result?: string; is_error?: boolean; num_turns?: number; usage?: Record<string, number> } = {};
      try {
        d = JSON.parse(raw);
      } catch {
        const error = dec(out.stderr).slice(-800) || raw.slice(-800);
        await logDelegation({ id, event: "failed", level: n, project }).catch((e) => console.error(e));
        return { ...reply(`error: DeepClaude did not finish (code ${out.code}).\n${error}\nNothing changed in the user's folder.`), isError: true };
      }
      const u = d.usage ?? {};
      const p = PRICE[n];
      const cost = ((u.cache_read_input_tokens ?? 0) * p.hit + ((u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)) * p.miss +
        (u.output_tokens ?? 0) * p.out) / 1e6;
      await logUsage("paid", out.code === 0 ? 200 : out.code, u, { model: LEVEL[n], cost, id, request: mask(task, root), ms: Date.now() - t0 }).catch((e) => console.error(e));

      // The proof: the test runs here, outside the executor, and the exit code is what counts.
      let proof = "No proof: no test command was given. Run a test before applying.";
      let testCode: number | undefined;
      if (test) {
        const t = await runTest(workDir, inCopy(test));
        testCode = t.code;
        proof = t.code === 0
          ? `Test run by this MCP: \`${test}\` → code 0 ✓ (${t.seconds} s)\n${lastLines(t.output, 5)}`
          : `Test run by this MCP: \`${test}\` → code ${t.code} ✗ FAILED (${t.seconds} s)\n${lastLines(t.output, 40)}`;
      }

      const exclude = prep.linked.map((l) => `:(exclude)${l}`);
      await gitCmd(copy, "add", "-A", "--", ".", ...exclude);
      const patch = (await gitCmd(copy, "diff", "--cached", "--binary", prep.base)).output;
      const stat = await git(copy, "diff", "--cached", "--stat", prep.base);
      const warning = usageWarning(jsonLines(await Deno.readTextFile(USAGE).catch(() => "")));
      const header = `${d.result ?? "(no text)"}\n\n— DeepClaude ${n} · ${d.num_turns ?? "?"} turns · ~US$ ${cost.toFixed(4)} (peak price)\n\n${proof}${warning ? `\n\n${warning}` : ""}`;
      const files = stat ? stat.split("\n").length - 1 : 0; // the last line of --stat is the summary
      if (!patch) {
        await logDelegation({ id, event: "empty", level: n, project, test: testCode, turns: d.num_turns, cost }).catch((e) => console.error(e));
        return reply(`${header}\n\nThe executor did not change any file. Nothing to apply.`);
      }
      await logDelegation({ id, event: "created", level: n, project, test: testCode, turns: d.num_turns, cost, files }).catch((e) => console.error(e));

      await Deno.mkdir(PATCHES, { recursive: true });
      const file = join(PATCHES, `${id}.patch`);
      await Deno.writeTextFile(file, patch + "\n");
      await Deno.writeTextFile(join(PATCHES, `${id}.json`), JSON.stringify({ root, created: new Date().toISOString() }));
      const diff = patch.length <= DIFF_IN_REPLY ? `\n\`\`\`diff\n${patch}\n\`\`\`` : `\nLarge diff (${patch.length} characters): read it at ${file}`;
      return reply(
        `${header}\n\nPatch ${id} (the user's folder has NOT changed yet):\n${stat}\n${diff}\n\n` +
          `Review the diff. If it is right and the proof passed, call apply_delegation with id "${id}"; otherwise discard_delegation ` +
          `(and, if it makes sense, delegate again with the error, or with level "pro").`,
      );
    } catch (e) {
      return { ...reply(`error: ${(e as Error).message}. Nothing changed in the user's folder.`), isError: true };
    } finally {
      if (copy) await removeCopy(root, copy);
    }
  },
);

const validId = z.string().regex(/^[0-9a-z-]+$/).describe("the patch id returned by delegate_code");

server.registerTool(
  "apply_delegation",
  {
    description: "Applies the patch of an already reviewed delegation to the user's folder (git apply). Use it only after reviewing the diff and seeing the proof pass.",
    inputSchema: { id: validId },
  },
  async ({ id }) => {
    const file = join(PATCHES, `${id}.patch`);
    const meta = await Deno.readTextFile(join(PATCHES, `${id}.json`)).then(JSON.parse, () => undefined) as { root: string } | undefined;
    if (!meta) return { ...reply(`error: patch ${id} does not exist (already applied or discarded?).`), isError: true };
    const r = await gitCmd(meta.root, "apply", "--whitespace=nowarn", file);
    if (!r.ok) {
      return {
        ...reply(`error: the patch does not apply cleanly (did the folder change since the delegation?):\n${r.error.slice(0, 1200)}\nThe patch is still at ${file}.`),
        isError: true,
      };
    }
    await Deno.remove(file).catch(() => {});
    await Deno.remove(join(PATCHES, `${id}.json`)).catch(() => {});
    await logDelegation({ id, event: "applied" }).catch((e) => console.error(e));
    return reply(`Patch ${id} applied to ${meta.root}:\n${await git(meta.root, "diff", "--stat")}\nTo undo, the user can use git diff/git restore on those files.`);
  },
);

server.registerTool(
  "discard_delegation",
  {
    description: "Discards the patch of a delegation that is no good. The user's folder does not change.",
    inputSchema: { id: validId },
  },
  async ({ id }) => {
    const existed = await Deno.stat(join(PATCHES, `${id}.json`)).then(() => true, () => false);
    await Deno.remove(join(PATCHES, `${id}.patch`)).catch(() => {});
    await Deno.remove(join(PATCHES, `${id}.json`)).catch(() => {});
    if (existed) await logDelegation({ id, event: "discarded" }).catch((e) => console.error(e));
    return reply(`Patch ${id} discarded.`);
  },
);

if (import.meta.main) await server.connect(new StdioServerTransport());

export { buildRequest, flashFailures, hashRequest, QuotaError, readCache, usageWarning, usedToday, withFallback };
