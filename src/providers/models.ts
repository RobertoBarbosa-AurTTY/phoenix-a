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
  group: "Claude" | "Grok" | "Copilot" | "DeepSeek" | "Free";
  detail: string;
}

export const MODEL_CHOICES: ModelChoice[] = [
  { id: "sonnet", label: "Sonnet", group: "Claude", detail: "equilibrado · plano Claude" },
  { id: "opus", label: "Opus", group: "Claude", detail: "o mais capaz · gasta mais do plano" },
  { id: "haiku", label: "Haiku", group: "Claude", detail: "rápido e econômico" },
  { id: "grok", label: "Grok", group: "Grok", detail: "modelo padrão do Grok Build · plano Grok" },
  { id: "copilot", label: "Copilot", group: "Copilot", detail: "modelo padrão do Copilot · plano Copilot" },
  { id: "deepclaude-pro", label: "DeepClaude Pro", group: "DeepSeek", detail: "V4 Pro no Claude Code · API paga por uso" },
  { id: "deepclaude-flash", label: "DeepClaude Flash", group: "DeepSeek", detail: "Flash no Claude Code · API paga por uso" },
  { id: "free", label: "DeepSeek Free", group: "Free", detail: "DeepSeek V4.1 Flash pelo SandBase · grátis" },
];

/** Whether `cmd` is an executable in PATH. */
function inPath(cmd: string): boolean {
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
    case "Grok":
      return inPath("grok") ? undefined : "grok não instalado";
    case "Copilot":
      return inPath("copilot") ? undefined : "copilot não instalado";
    case "DeepSeek":
      if (!inPath("claude")) return "precisa do claude instalado";
      return deepseekKey() ? undefined : "sem chave: ⏎ pede a chave";
    case "Free":
      if (!inPath("claude")) return "precisa do claude instalado";
      return sandbaseKey() ? undefined : "sem chave: ⏎ pede a chave";
  }
}
