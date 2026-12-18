/**
 * DeepSeek through Claude Code: the same `claude -p` session, pointed at DeepSeek's
 * Anthropic-compatible API (https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/).
 * Tools, permissions, history and resume work exactly as with Claude; only the model answering changes.
 *
 * The API key comes from $DEEPSEEK_API_KEY or ~/.config/phoenix-a/deepseek.key (mode 600,
 * written by `/deepseek`); it never goes into the chat or the config file.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configDir } from "../lib/system.js";
import { proxyLogFile, startProxy } from "../proxy/server.js";

const BASE_URL = "https://api.deepseek.com/anthropic";
/** API id for `/deepclaude flash`. */
export const DEEPSEEK_DEFAULT = "deepseek-flash";
/** API id for `/deepclaude pro`. */
export const DEEPCLAUDE_PRO = "deepseek-v4-pro";

const deepclaudeKey = (model: string) => model.trim().toLowerCase().replace(/\s+/g, "-");

/** `deepclaude pro`, `deepclaude flash`, the old `deepseek` name, or a raw DeepSeek model id. */
export function isDeepseekModel(model: string | undefined): boolean {
  if (!model) return false;
  const id = deepclaudeKey(model);
  return id === "deepclaude-pro" || id === "deepclaude-flash" || id === "deepseek" || id.startsWith("deepseek-");
}

/**
 * Model id stored on the tab. Accepts the spaced form (`deepclaude pro`) and the old names.
 * Bare `deepclaude` is returned unchanged so the command can ask which tier.
 */
export function normalizeModelId(model: string): string {
  const id = deepclaudeKey(model);
  if (id === "deepclaude-pro" || id === "deepseek-v4-pro") return "deepclaude-pro";
  if (id === "deepclaude-flash" || id === "deepseek" || id === "deepseek-flash") return "deepclaude-flash";
  return model.trim();
}

/** The model name sent to the API. */
export function deepseekModel(model: string): string {
  const id = normalizeModelId(model);
  if (id === "deepclaude-pro") return DEEPCLAUDE_PRO;
  if (id === "deepclaude-flash") return DEEPSEEK_DEFAULT;
  return model;
}

export function deepseekKeyPath(): string {
  return join(configDir, "deepseek.key");
}

export function deepseekKey(): string | undefined {
  const env = process.env.DEEPSEEK_API_KEY?.trim();
  if (env) return env;
  const path = deepseekKeyPath();
  if (!existsSync(path)) return undefined;
  return readFileSync(path, "utf8").trim() || undefined;
}

/** Saves the key readable only by the user. */
export function saveDeepseekKey(key: string): void {
  const path = deepseekKeyPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, key.trim() + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

/**
 * Environment for `claude` so every request (subagents and small background calls too) goes to DeepSeek.
 * Goes through the local proxy for real-time cost tracking and cache-hit logging. Pruning starts in
 * `auto`: it only kicks in once the prompt cache is cold, so a warm cache is never broken. Can be
 * switched at runtime with POST /_proxy/mode.
 */
export function deepseekEnv(model: string, key: string): NodeJS.ProcessEnv {
  const name = deepseekModel(model);
  const proxy = startProxy({
    target: BASE_URL,
    prune: "auto",
    cost: (used, u, at) =>
      deepseekCost(
        {
          [used]: {
            inputTokens: u.input_tokens,
            outputTokens: u.output_tokens,
            cacheReadInputTokens: u.cache_read_input_tokens,
            cacheCreationInputTokens: u.cache_creation_input_tokens,
          },
        },
        at,
      ),
    log: proxyLogFile(),
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ANTHROPIC_BASE_URL: proxy.url,
    ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_MODEL: name,
    ANTHROPIC_DEFAULT_OPUS_MODEL: name,
    ANTHROPIC_DEFAULT_SONNET_MODEL: name,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: name,
    CLAUDE_CODE_SUBAGENT_MODEL: name,
  };
  delete env.ANTHROPIC_API_KEY;
  return env;
}

// ------------------------------------------------------------- cost

/**
 * USD per 1M tokens at peak; off-peak costs half.
 * https://api-docs.deepseek.com/quick_start/pricing (checked 2026-12-12).
 */
const PEAK_PRICES: Record<string, { hit: number; miss: number; out: number }> = {
  "deepseek-flash": { hit: 0.006, miss: 0.3, out: 1.2 },
  "deepseek-v4-pro": { hit: 0.044, miss: 1.32, out: 3.96 },
};

/** Peak windows in UTC hours [start, end), Monday to Friday. Chinese public holidays are off-peak but not tracked here. */
const PEAK_UTC: [number, number][] = [
  [1, 4],
  [6, 10],
];

function isPeakAt(d: Date): boolean {
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const h = d.getUTCHours();
  return PEAK_UTC.some(([a, b]) => h >= a && h < b);
}

/** Whether it is peak now, and when that changes (windows start and end on whole UTC hours). */
export function deepseekPeak(now = new Date()): { peak: boolean; until: Date } {
  const peak = isPeakAt(now);
  const t = new Date(now);
  t.setUTCMinutes(0, 0, 0);
  for (let i = 0; i < 24 * 8; i++) {
    t.setUTCHours(t.getUTCHours() + 1);
    if (isPeakAt(t) !== peak) break;
  }
  return { peak, until: t };
}

/** Token counts per model, as Claude Code's result `modelUsage` gives them. */
export interface ModelTokens {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

/**
 * Cost in USD of the tokens used, priced at `at`. Claude Code's `inputTokens` are the cache misses;
 * cache writes are billed as misses too. Unknown names (legacy flash aliases) use the Flash price.
 */
export function deepseekCost(usage: Record<string, ModelTokens>, at = new Date()): number {
  const factor = isPeakAt(at) ? 1 : 0.5;
  let usd = 0;
  for (const [model, u] of Object.entries(usage)) {
    const p = PEAK_PRICES[deepseekModel(model)] ?? PEAK_PRICES[DEEPSEEK_DEFAULT]!;
    const miss = (u.inputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0);
    usd += (miss * p.miss + (u.cacheReadInputTokens ?? 0) * p.hit + (u.outputTokens ?? 0) * p.out) / 1e6;
  }
  return usd * factor;
}

/** Account balance in USD, from DeepSeek; undefined without a key or when the call fails. */
export async function deepseekBalance(): Promise<number | undefined> {
  const key = deepseekKey();
  if (!key) return undefined;
  const r = await balanceFor(key);
  return typeof r === "number" ? r : undefined;
}

/** Balance in USD for `key`, "invalid" when DeepSeek refuses it, "offline" when it cannot be asked. */
async function balanceFor(key: string): Promise<number | "invalid" | "offline"> {
  try {
    const res = await fetch("https://api.deepseek.com/user/balance", {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 || res.status === 403) return "invalid";
    if (!res.ok) return "offline";
    const body = (await res.json()) as { balance_infos?: { currency: string; total_balance: string }[] };
    const usd = body.balance_infos?.find((b) => b.currency === "USD");
    return usd ? Number(usd.total_balance) : 0;
  } catch {
    return "offline";
  }
}

/**
 * Checks a key before it is saved: with a wrong one Claude Code retries the 401 and the chat
 * just keeps "thinking". Returns an error to show, or undefined when the key is good
 * (or DeepSeek cannot be reached to tell).
 */
export async function checkDeepseekKey(key: string): Promise<string | undefined> {
  const k = key.trim();
  if (!k.startsWith("sk-")) return "that is not an API key: it starts with sk- (platform.deepseek.com/api_keys)";
  return (await balanceFor(k)) === "invalid" ? "DeepSeek refused that key: check it or create another at platform.deepseek.com/api_keys" : undefined;
}

/** Price per 1M tokens of `model` at `at`, off-peak discount applied. */
export function deepseekRate(model: string, at = new Date()): { hit: number; miss: number; out: number } {
  const p = PEAK_PRICES[deepseekModel(model)] ?? PEAK_PRICES[DEEPSEEK_DEFAULT]!;
  const f = isPeakAt(at) ? 1 : 0.5;
  return { hit: p.hit * f, miss: p.miss * f, out: p.out * f };
}

/** The peak windows in this computer's time zone, e.g. "22:00–01:00 and 03:00–07:00". */
export function deepseekPeakHoursLocal(): string {
  const local = (h: number) => new Date(Date.UTC(2026, 0, 6, h)).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return PEAK_UTC.map(([a, b]) => `${local(a)}–${local(b)}`).join(" and ");
}
