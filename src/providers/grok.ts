import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PlanLimits } from "../claude/session.js";
import { AcpSession, type AcpProvider, type MappedTool } from "./acp.js";

/** `grok`, `grok:<model>` or a model name such as `grok-4.7` selects this backend. */
export function isGrokModel(model: string | undefined): boolean {
  return !!model && (model === "grok" || model.startsWith("grok:") || model.startsWith("grok-"));
}

/** Tab session ids of Grok conversations carry this prefix, so Claude never tries to resume one. */
export const GROK_SESSION_PREFIX = "grok:";

export interface GrokOptions {
  cwd: string;
  model?: string;
  /** The tab's session id; resumed only when it is a Grok one. */
  resume?: string;
}

/** The plan's weekly usage, from `grok usage --json`; undefined when Grok cannot tell. */
export function grokUsage(): Promise<PlanLimits | undefined> {
  return new Promise((resolve) => {
    const proc = spawn("grok", ["usage", "--json"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    proc.stdout.on("data", (c: Buffer) => (out += c.toString()));
    const timer = setTimeout(() => proc.kill(), 30_000);
    proc.on("error", () => resolve(undefined));
    proc.on("exit", () => {
      clearTimeout(timer);
      try {
        const u = JSON.parse(out);
        if (u.status !== "ok" || typeof u.usedPercent !== "number") return resolve(undefined);
        const resets = Date.parse(u.resetsAt);
        resolve({ week: u.usedPercent / 100, weekResets: Number.isNaN(resets) ? undefined : resets / 1000, at: Date.now(), source: "grok" });
      } catch {
        resolve(undefined);
      }
    });
  });
}

const LOGIN_HINT = "Grok sem login: rode `grok login --device-auth` num terminal.";

/** Grok tool names and inputs in Claude Code's shape, so diffs, undo and "always allow" work unchanged. */
function asClaudeTool(name: string, input: Record<string, unknown>): MappedTool {
  switch (name) {
    case "write":
      return { name: "Write", input: { file_path: input.file_path, content: input.content } };
    case "search_replace":
      return {
        name: "Edit",
        input: { file_path: input.file_path, old_string: input.old_string, new_string: input.new_string, replace_all: input.replace_all },
      };
    case "read_file":
      return { name: "Read", input: { file_path: input.target_file } };
    case "run_terminal_command":
      return { name: "Bash", input: { command: input.command, description: input.description } };
    default:
      return { name, input };
  }
}

function toolName(update: any): string {
  return update._meta?.["x.ai/tool"]?.name ?? update.title ?? "tool";
}

/** Reasoning levels `grok agent --reasoning-effort` accepts that Phoenix also has. */
const GROK_EFFORTS = ["low", "medium", "high"];

/** Grok Build as an ACP agent (`grok agent stdio`). */
export const grokProvider: AcpProvider = {
  agent: "grok",
  label: "Grok",
  prefix: GROK_SESSION_PREFIX,
  // Images from image_gen/image_edit land in <session>/images; answers link them relative to it.
  sessionDir: (cwd, id) => join(homedir(), ".grok", "sessions", encodeURIComponent(cwd), id),
  command(model, effort) {
    const args = ["agent"];
    if (model && model !== "grok") args.push("-m", model.replace(/^grok:/, ""));
    // Without this Grok reasons at "high", which spends the weekly Plus limit fast.
    if (effort && GROK_EFFORTS.includes(effort)) args.push("--reasoning-effort", effort);
    args.push("stdio");
    return { cmd: "grok", args };
  },
  authMethod: "cached_token",
  loginHint: LOGIN_HINT,
  tool(update) {
    if (!update.rawInput || !Object.keys(update.rawInput).length) return undefined;
    const { variant: _variant, ...input } = update.rawInput;
    return asClaudeTool(toolName(update), input);
  },
  usage: grokUsage,
};

/**
 * Grok Build over ACP. Reading .env is blocked by a deny rule in ~/.grok/config.toml
 * (rules passed as flags are ignored here).
 */
export class GrokSession extends AcpSession {
  constructor(options: GrokOptions) {
    super(grokProvider, options);
  }
}
