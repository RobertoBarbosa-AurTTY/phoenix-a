/**
 * The models the picker (/modelo) offers. Each tab keeps its own choice; any other name
 * still works by typing it ("outro…" in the picker, or /modelo <nome>).
 */
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { deepseekKey } from "./deepseek.js";
import { sandbaseKey } from "./sandbase.js";

export interface ModelChoice {
  /** What /modelo receives. */
  id: string;
  label: string;
  /** Group header shown above the first model of each backend. */
  group: "Claude" | "DeepSeek" | "Free";
  detail: string;
}

/**
 * The orchestrator: Claude with the routing rule and the deepseek MCP, which hands work to DeepSeek.
 * Sonnet by default; Opus is chosen per tab when a task needs it, because it spends far more of the plan.
 */
export const ORCHESTRATOR = "orquestrador";
export const ORCHESTRATOR_OPUS = "orquestrador-opus";
export const isOrchestrator = (model: string | undefined) => model === ORCHESTRATOR || model === ORCHESTRATOR_OPUS;

/**
 * Only the orchestrator is offered (Sonnet or Opus); sonnet, opus, haiku, deepclaude-pro/flash and free still work typed
 * (/modelo <nome>, /deepclaude pro|flash).
 */
export const MODEL_CHOICES: ModelChoice[] = [
  { id: ORCHESTRATOR, label: "DeepClaude", group: "Claude", detail: "orquestrador: Claude Sonnet decide, DeepSeek executa (MCP deepseek)" },
  { id: ORCHESTRATOR_OPUS, label: "DeepClaude Opus", group: "Claude", detail: "o mesmo com Opus: para arquitetura e tarefas difíceis · gasta mais do plano" },
];

/** What `claude --model` receives for a Claude-backed tab. */
export const claudeModel = (model: string | undefined) =>
  model === ORCHESTRATOR ? "sonnet" : model === ORCHESTRATOR_OPUS ? "opus" : model;

/** Whether `cmd` is an executable in PATH. */
export function inPath(cmd: string): boolean {
  return (process.env.PATH ?? "").split(delimiter).some((dir) => {
    try {
      accessSync(join(dir, cmd), constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}

/** Why a backend cannot be used right now (shown next to it); undefined = ready. */
export function unavailable(group: ModelChoice["group"]): string | undefined {
  switch (group) {
    case "Claude":
      return inPath("claude") ? undefined : "claude não instalado";
    case "DeepSeek":
      if (!inPath("claude")) return "precisa do claude instalado";
      return deepseekKey() ? undefined : "sem chave: ⏎ pede a chave";
    case "Free":
      if (!inPath("claude")) return "precisa do claude instalado";
      return sandbaseKey() ? undefined : "sem chave: ⏎ pede a chave";
  }
}
