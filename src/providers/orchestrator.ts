/**
 * DeepClaude, the orchestrator: Claude Opus decides and reviews, DeepSeek does the cheap work through
 * the `deepseek` MCP (mcp/deepseek.ts). phx starts that MCP and appends the routing rule itself, so the
 * orchestrator behaves the same on every machine, with nothing set up in the user's Claude config.
 */
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { inPath } from "./models.js";

const DEEPSEEK_SERVER = fileURLToPath(new URL("../../mcp/deepseek.ts", import.meta.url));

/** Text-only tools: they edit nothing, so they run without a permission card. delegar_codigo still asks. */
export const DEEPSEEK_ALLOWED_TOOLS = ["resumir_documentar", "extrair"].map((t) => `mcp__deepseek__${t}`);

/** The `--mcp-config` entry for the deepseek MCP, or undefined when Deno is not installed. */
export function deepseekMcpServer(): { command: string; args: string[] } | undefined {
  if (!inPath("deno")) return undefined;
  return {
    command: "deno",
    args: [
      "run", "--quiet", "--no-lock", "--node-modules-dir=none",
      "--allow-net=api.sandbase.ai",
      "--allow-read",
      `--allow-write=${join(homedir(), ".cache", "deepseek")}`,
      "--allow-env",
      "--allow-run=claude,git",
      DEEPSEEK_SERVER,
    ],
  };
}

export const ORCHESTRATOR_PROMPT = [
  "Orchestrator mode (DeepClaude): you are the orchestrator. You talk to the user, decide, plan and review;",
  "DeepSeek does the cheap work through the deepseek MCP tools. Route work like this:",
  "- Text-only work (documentation, README, docstrings, summaries of code, logs or diffs, classifications): mcp__deepseek__resumir_documentar.",
  "- Extraction and helper tasks (list fields, endpoints, tables or dependencies; build JSON/CSV from text or code; compare lists): mcp__deepseek__extrair.",
  "  For both, pass files by absolute path in `arquivos` instead of reading them yourself, and review the result before using it.",
  "- Well-scoped code work (unit tests, simple debugging, an isolated fix, a small and fully specified feature): mcp__deepseek__delegar_codigo,",
  "  only after the user approved the change. Describe it as for a junior dev: files, what to change, done criteria and the test command.",
  "  Use nivel 'pro' only for a bigger task or one that 'flash' got wrong. When it returns, review the diff (git diff) yourself before calling it done.",
  "Do it yourself: architecture, complex business rules, unclear requirements, security-sensitive changes, commits, and the final review.",
  "Small one-step actions (a quick read, a one-line edit, a command) are faster done directly than delegated.",
  "If a deepseek tool fails (daily quota, 429, missing key), say so in one line and do the work yourself.",
].join("\n");
