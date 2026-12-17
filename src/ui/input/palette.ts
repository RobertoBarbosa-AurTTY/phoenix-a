/** The ctrl+k command palette: every action, with its shortcut, filtered by typing. */
import { dashboardToday } from "../../lib/dashboard.js";
import { tabModel } from "../../state/reducer.js";
import { nextEffort } from "../app/commands.js";
import type { Ctl } from "../app/controller.js";
import type { PaletteAction } from "../app/types.js";
import { runCommand } from "./slashCommands.js";

export function paletteActions(ctl: Ctl): PaletteAction[] {
  const { core, view, workspace: ws, logs, flows, tickets, agents } = ctl;
  const { state, tab, dispatch } = core;
  return [
    { label: "Nova conversa", detail: "^n", run: ws.newConversation },
    ...logs.containers.map((c) => ({ label: `Logs do container ${c}`, detail: "/logs", run: () => void logs.openLogs(c) })),
    ...(logs.stream ? [{ label: "Fechar painel de logs", detail: "x", run: logs.closeLogs }] : []),
    {
      label: state.redact ? "Desligar filtro de dados sensíveis" : "Ligar filtro de dados sensíveis",
      detail: "/filtro",
      run: () => void runCommand(ctl, "filtro", ""),
    },
    { label: "Nova aba (outro diretório)…", detail: "/aba", run: ws.openNewTabPrompt },
    { label: "Fechar aba", detail: "/fechar", run: () => ws.closeTab() },
    { label: `Modo ${tab.mode === "agent" ? "CHAT (sem ferramentas)" : "AGENTE"}`, detail: "⇧tab", run: ws.toggleMode },
    { label: `Orquestração (${flows.flows.length})`, detail: "/orquestracao", run: flows.openFlows },
    { label: `Tickets de demanda (${tickets.pendingTickets.length} pendentes)`, detail: "/tickets", run: () => tickets.openTickets() },
    { label: `Trocar agente… (atual: ${agents.activeAgent?.name ?? "padrão"})`, detail: "^g", run: agents.openAgents },
    { label: `Trocar modelo… (nesta aba: ${tabModel(tab, state, agents.activeAgent?.model) ?? "padrão"})`, detail: "/modelo", run: () => runCommand(ctl, "modelo", "") },
    { label: `Esforço: ${state.effort} → ${nextEffort(state.effort)}`, detail: "/esforco", run: () => runCommand(ctl, "esforco", "") },
    { label: state.details ? "Recolher etapas de processamento" : "Mostrar etapas de processamento", detail: "/detalhes", run: () => dispatch({ type: "toggle-details" }) },
    { label: `Trocar tema (atual: ${state.theme})`, detail: "^t", run: ws.cycleTheme },
    { label: state.sidebar ? "Ocultar painel" : "Mostrar painel", detail: "^b", run: () => dispatch({ type: "toggle-sidebar" }) },
    ...state.tabs.map((x, i) => ({ label: `Ir para aba ${i + 1}: ${x.name}`, detail: `alt+${i + 1}`, run: () => ws.switchTab(i) })),
    { label: "Consumo de hoje e economia", detail: "^d", run: () => view.setOverlay({ kind: "dashboard", data: dashboardToday() }) },
    { label: "Ajuda", detail: "F1", run: () => view.setOverlay({ kind: "help" }) },
    { label: "Sair", detail: "^q", run: ctl.quit },
  ];
}

/** Palette entries whose label contains the query (case-insensitive). */
export const filterPalette = (actions: PaletteAction[], query: string): PaletteAction[] =>
  actions.filter((a) => a.label.toLowerCase().includes(query.toLowerCase()));
