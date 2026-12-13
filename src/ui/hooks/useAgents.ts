/**
 * Custom agents: .md files whose body is appended to the system prompt (and
 * may set model/effort). Here: the list for the active project, the picker,
 * and switching the agent in use.
 */
import { useMemo, useState } from "react";
import { type Agent, loadAgents } from "../../lib/agents.js";
import { I } from "../icons.js";
import type { AppCore } from "./useAppCore.js";
import type { Sessions } from "./useSessions.js";
import type { ViewState } from "./useViewState.js";

export function useAgents(core: AppCore, view: ViewState, sessions: Sessions) {
  const { dispatch, state, tab, notice } = core;

  /** Bumped after an agent file is saved or created, so the list is read again. */
  const [agentsVersion, setAgentsVersion] = useState(0);
  const reloadAgents = () => setAgentsVersion((v) => v + 1);
  const agents = useMemo(() => loadAgents(tab.cwd), [tab.cwd, agentsVersion]);
  const activeAgent: Agent | undefined = state.agent ? agents.find((a) => a.id === state.agent) : undefined;

  /** Switches the agent (undefined = default concise style); applies from the next message. */
  const setAgent = (id: string | undefined) => {
    if (tab.busy) return notice("espere a resposta terminar antes de trocar o agente");
    const agent = id ? loadAgents(tab.cwd).find((a) => a.id === id) : undefined;
    if (id && !agent) return notice(`agente "${id}" não encontrado · /agentes lista os disponíveis`, "error");
    dispatch({ type: "set-agent", agent: agent?.id });
    // An agent that names a model brings it to this tab (other tabs keep theirs).
    if (agent?.model) dispatch({ type: "set-model", tabId: tab.id, model: agent.model });
    // The system prompt (agent included) is recorded once per conversation, so a different
    // agent only applies to a new one. Restarting mid-conversation would send a different
    // prefix and lose whatever the provider had cached; keeping this session is the cheap path.
    const current = tab.blocks.length > 0;
    if (!current) sessions.restartIdleSessions();
    const name = agent ? agent.name : "padrão (conciso)";
    notice(`${I.agent} agente: ${name} · ${current ? "vale a partir de uma nova conversa (/nova)" : "vale a partir da próxima mensagem"}`);
  };

  /** Opens the picker on the agent in use. */
  const openAgents = () => {
    reloadAgents();
    const current = activeAgent ? agents.indexOf(activeAgent) + 1 : 0;
    view.setOverlay({ kind: "agents", index: current });
  };

  return { agents, activeAgent, reloadAgents, setAgent, openAgents };
}

export type Agents = ReturnType<typeof useAgents>;
