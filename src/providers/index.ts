import type { Agent } from "../state/types.js";
import { AcpSession, type AcpProvider } from "./acp.js";
import { copilotProvider, isCopilotModel } from "./copilot.js";
import { grokProvider, isGrokModel } from "./grok.js";

export const ACP_PROVIDERS: AcpProvider[] = [grokProvider, copilotProvider];

/** The ACP agent a model name selects (`grok…`, `copilot…`); undefined means Claude. */
export function acpProviderFor(model: string | undefined): AcpProvider | undefined {
  if (isGrokModel(model)) return grokProvider;
  if (isCopilotModel(model)) return copilotProvider;
  return undefined;
}

/** Which ACP agent a tab's session id belongs to; undefined for a Claude session. */
export function sessionAgent(sessionId: string | undefined): Agent | undefined {
  return sessionId ? ACP_PROVIDERS.find((p) => sessionId.startsWith(p.prefix))?.agent : undefined;
}

export function newAcpSession(provider: AcpProvider, options: { cwd: string; model?: string; resume?: string }): AcpSession {
  return new AcpSession(provider, options);
}

/** Folders where a tab's relative image paths may point: its cwd, then the agent's session folder. */
export function imageRoots(cwd: string, sessionId: string | undefined): string[] {
  const provider = sessionId ? ACP_PROVIDERS.find((p) => sessionId.startsWith(p.prefix)) : undefined;
  const dir = provider?.sessionDir?.(cwd, sessionId!.slice(provider.prefix.length));
  return dir ? [cwd, dir] : [cwd];
}
