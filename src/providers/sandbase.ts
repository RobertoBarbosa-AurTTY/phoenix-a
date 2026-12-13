/**
 * The free model: DeepSeek through SandBase (https://api.sandbase.ai), run like DeepSeek's
 * own API: the same `claude -p` session pointed at an Anthropic-compatible endpoint.
 *
 * `free` uses DeepSeek V4.1 Flash; `free:<model>` any other SandBase model (e.g. free:z-ai/glm-5.3).
 * The API key comes from $SANDBASE_API_KEY or ~/.config/phoenix-a/sandbase.key (mode 600,
 * written by `/sandbase`); it never goes into the chat or the config file.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FREE_DAILY_LIMIT, freeQuota, freeResetLabel, noteFreeRequest } from "../lib/freeQuota.js";
import { configDir } from "../lib/system.js";
import { startProxy } from "../proxy/server.js";

const BASE_URL = "https://api.sandbase.ai";
export const FREE_DEFAULT = "deepseek/deepseek-v4.1-flash:free";

export function isFreeModel(model: string | undefined): boolean {
  return model === "free" || !!model?.startsWith("free:");
}

/** The model name sent to SandBase. */
export function freeModel(model: string): string {
  return model.startsWith("free:") ? model.slice(5) : FREE_DEFAULT;
}

export function sandbaseKeyPath(): string {
  return join(configDir, "sandbase.key");
}

export function sandbaseKey(): string | undefined {
  const env = process.env.SANDBASE_API_KEY?.trim();
  if (env) return env;
  const path = sandbaseKeyPath();
  if (!existsSync(path)) return undefined;
  return readFileSync(path, "utf8").trim() || undefined;
}

/** Saves the key readable only by the user. */
export function saveSandbaseKey(key: string): void {
  const path = sandbaseKeyPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, key.trim() + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

/** An error to show when SandBase refuses the key; undefined when it is good (or SandBase cannot be reached). */
export async function checkSandbaseKey(key: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${BASE_URL}/v1/models`, {
      headers: { Authorization: `Bearer ${key.trim()}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 401 || res.status === 403) return "o SandBase recusou essa chave: confira no painel do SandBase";
  } catch {
    // offline: save it anyway
  }
  return undefined;
}

/**
 * Environment for `claude` so the main session goes to SandBase through the local
 * proxy. The proxy counts each model call against the daily cap and, when asked,
 * prunes old tool outputs. Subagents are not pointed at this model: the session
 * also denies the Agent and Task tools.
 */
export function sandbaseEnv(model: string, key: string, prune = false): NodeJS.ProcessEnv {
  const name = freeModel(model);
  const proxy = startProxy({
    target: BASE_URL,
    prune,
    admit: () =>
      freeQuota().used >= FREE_DAILY_LIMIT
        ? `limite diário do free esgotado (${FREE_DAILY_LIMIT}/${FREE_DAILY_LIMIT}). Zera às ${freeResetLabel()}.`
        : undefined,
    onForward: () => noteFreeRequest(),
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ANTHROPIC_BASE_URL: proxy.url,
    ANTHROPIC_AUTH_TOKEN: key,
    ANTHROPIC_MODEL: name,
    ANTHROPIC_DEFAULT_OPUS_MODEL: name,
    ANTHROPIC_DEFAULT_SONNET_MODEL: name,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: name,
  };
  delete env.ANTHROPIC_API_KEY;
  delete env.CLAUDE_CODE_SUBAGENT_MODEL;
  return env;
}
