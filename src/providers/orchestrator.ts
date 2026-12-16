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

/**
 * Tools that change nothing in the user's folder run without a permission card. delegar_codigo asks
 * (it costs money and sends code out); aplicar_delegacao asks (it is what changes the folder).
 */
export const DEEPSEEK_ALLOWED_TOOLS = ["resumir_documentar", "extrair", "descartar_delegacao"].map((t) => `mcp__deepseek__${t}`);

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
      "--allow-run=claude,git,sh",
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
  "  only after the user approved the change. Describe it as for a junior dev: files, what to change and done criteria, and always pass `teste`.",
  "  It works on a copy of the repo and returns a patch, the diff and the REAL exit code of `teste`; the user's folder does not change yet.",
  "  Review the diff. If it is right and the test passed, call mcp__deepseek__aplicar_delegacao with its id; otherwise mcp__deepseek__descartar_delegacao,",
  "  then delegate again with the error (nivel 'pro' if 'flash' failed twice) or do it yourself. Never apply a patch whose test failed.",
  "Do it yourself: architecture, complex business rules, unclear requirements, security-sensitive changes, commits, and the final review.",
  "Small one-step actions (a quick read, a one-line edit, a command) are faster done directly than delegated.",
  "If a deepseek tool fails (daily quota, 429, missing key), say so in one line and do the work yourself.",
].join("\n");

/** Appended in a work project, where delegar_codigo is denied. */
export const WORK_PROJECT_PROMPT =
  "This is a work project: its code must not leave the machine unmasked, so delegar_codigo is turned off here " +
  "(the user marked it with /trabalho). Do code work yourself. resumir_documentar and extrair still work: they mask secrets and personal data before sending.";
