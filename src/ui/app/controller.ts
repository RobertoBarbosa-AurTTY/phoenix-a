/**
 * Wires the App's hooks together and returns them as one object, `Ctl`, that
 * the input routers (keyboard, mouse, slash commands, palette) receive.
 *
 * Dependency order: core → view → sessions → flows → tickets → agents →
 * file editor / logs / code editor / workspace / sync. A hook only reaches hooks
 * created before it; session events reach later ones through `listeners`.
 */
import { useApp } from "ink";
import { useRef } from "react";
import type { AppState } from "../../state/types.js";
import { useAgents } from "../hooks/useAgents.js";
import { useAppCore } from "../hooks/useAppCore.js";
import { useCodeEdit } from "../hooks/useCodeEdit.js";
import { useFileEditor } from "../hooks/useFileEditor.js";
import { useFlows } from "../hooks/useFlows.js";
import { useLogsPanel } from "../hooks/useLogsPanel.js";
import { type SessionListeners, useSessions } from "../hooks/useSessions.js";
import { useSync } from "../hooks/useSync.js";
import { useTickets } from "../hooks/useTickets.js";
import { useViewState } from "../hooks/useViewState.js";
import { useWorkspace } from "../hooks/useWorkspace.js";

export function useController(initial: AppState) {
  const { exit } = useApp();
  const core = useAppCore(initial);
  const view = useViewState();
  const listeners = useRef<SessionListeners>({ ticketsChanged: () => {}, ticketEvent: () => {}, turnEnd: () => {} });
  const sessions = useSessions(core, view, listeners);
  const flows = useFlows(core, view, sessions, listeners);
  const tickets = useTickets(core, view, flows, listeners);
  const agents = useAgents(core, view, sessions);
  const files = useFileEditor(core, view, { sessions, agents, tickets, flows });
  const logs = useLogsPanel(core, view, sessions, flows);
  const code = useCodeEdit(core, view, sessions);
  const workspace = useWorkspace(core, view, sessions);
  const sync = useSync(core, view, { sessions, agents, flows, tickets });

  const quit = () => {
    logs.stopLogs();
    sessions.stopAll();
    exit();
  };

  return { core, view, sessions, flows, tickets, agents, files, logs, code, workspace, sync, quit };
}

export type Ctl = ReturnType<typeof useController>;
