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
    { label: "New conversation", detail: "^n", run: ws.newConversation },
    ...logs.containers.map((c) => ({ label: `Container logs: ${c}`, detail: "/logs", run: () => void logs.openLogs(c) })),
    ...(logs.stream ? [{ label: "Close logs panel", detail: "x", run: logs.closeLogs }] : []),
    {
      label: state.redact ? "Turn off sensitive data filter" : "Turn on sensitive data filter",
      detail: "/filter",
      run: () => void runCommand(ctl, "filter", ""),
    },
    { label: "New tab (another directory)…", detail: "/tab", run: ws.openNewTabPrompt },
    { label: "Close tab", detail: "/close", run: () => ws.closeTab() },
    { label: `${tab.mode === "agent" ? "CHAT mode (no tools)" : "AGENT mode"}`, detail: "⇧tab", run: ws.toggleMode },
    { label: `Flows (${flows.flows.length})`, detail: "/flows", run: flows.openFlows },
    { label: `Tickets (${tickets.pendingTickets.length} open)`, detail: "/tickets", run: () => tickets.openTickets() },
    { label: `Switch agent… (current: ${agents.activeAgent?.name ?? "default"})`, detail: "^g", run: agents.openAgents },
    { label: `Switch model… (this tab: ${tabModel(tab, state, agents.activeAgent?.model) ?? "default"})`, detail: "/model", run: () => runCommand(ctl, "model", "") },
    { label: `Effort: ${state.effort} → ${nextEffort(state.effort)}`, detail: "/effort", run: () => runCommand(ctl, "effort", "") },
    { label: state.details ? "Collapse processing steps" : "Show processing steps", detail: "/details", run: () => dispatch({ type: "toggle-details" }) },
    { label: `Switch theme (current: ${state.theme})`, detail: "^t", run: ws.cycleTheme },
    { label: state.sidebar ? "Hide sidebar" : "Show sidebar", detail: "^b", run: () => dispatch({ type: "toggle-sidebar" }) },
    ...state.tabs.map((x, i) => ({ label: `Go to tab ${i + 1}: ${x.name}`, detail: `alt+${i + 1}`, run: () => ws.switchTab(i) })),
    { label: "Today's usage and savings", detail: "^d", run: () => view.setOverlay({ kind: "dashboard", data: dashboardToday() }) },
    { label: "Help", detail: "F1", run: () => view.setOverlay({ kind: "help" }) },
    { label: "Quit", detail: "^q", run: ctl.quit },
  ];
}

/** Palette entries whose label contains the query (case-insensitive). */
export const filterPalette = (actions: PaletteAction[], query: string): PaletteAction[] =>
  actions.filter((a) => a.label.toLowerCase().includes(query.toLowerCase()));
