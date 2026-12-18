/**
 * Demand tickets: notes in the Obsidian vault (or a local folder) that Claude
 * opens through the tickets MCP, saved in the sync database. Here: listing them
 * for the active project, changing status by hand, and telling Claude and the
 * flows about it.
 */
import { type MutableRefObject, useMemo, useState } from "react";
import { basename } from "node:path";
import type { FlowTrigger } from "../../lib/flows.js";
import { pushTicketNow } from "../../lib/sync.js";
import { listSessionNotes } from "../../lib/sessionNotes.js";
import { type Ticket, type TicketStatus, listTickets, updateTicket } from "../../lib/tickets.js";
import * as ed from "../editor.js";
import { I } from "../icons.js";
import type { AppCore } from "./useAppCore.js";
import type { Flows } from "./useFlows.js";
import type { SessionListeners } from "./useSessions.js";
import type { ViewState } from "./useViewState.js";

export function useTickets(core: AppCore, view: ViewState, flows: Flows, listeners: MutableRefObject<SessionListeners>) {
  const { dispatch, tab, notice } = core;

  /** Bumped when tickets may have changed (Claude's tools, a turn ending, an edit here). */
  const [ticketsVersion, setTicketsVersion] = useState(0);
  const reloadTickets = () => setTicketsVersion((v) => v + 1);
  listeners.current.ticketsChanged = reloadTickets;

  const allTickets = useMemo(() => listTickets(), [ticketsVersion]);
  const allSessions = useMemo(() => listSessionNotes(), [ticketsVersion]);
  const project = basename(tab.cwd);
  // Conversations are global: the same list whatever folder the tab is in.
  const projectSessions = allSessions;
  const projectTickets = allTickets.filter((x) => x.project === project);
  const pendingTickets = projectTickets.filter((x) => x.status === "open");
  const historyTickets = projectTickets.filter((x) => x.status !== "open");

  const openTickets = (all = false) => view.setOverlay({ kind: "tickets", index: 0, all });

  const setTicketStatus = (ticket: Ticket, status: TicketStatus, result?: string) => {
    let updated: Ticket | undefined;
    try {
      updated = updateTicket(ticket.id, { status, result });
    } catch (err) {
      return notice(`could not update ticket #${ticket.id}: ${(err as Error).message}`, "error");
    }
    if (updated) void pushTicketNow(updated).catch(() => {});
    reloadTickets();
    notice(`${I.ticket} #${ticket.id} ${ticket.title} → ${status}`);
    // Claude learns about it with the next message, so it does not reopen or redo the work.
    dispatch({ type: "add-context", tabId: tab.id, text: `[The user marked ticket #${ticket.id} "${ticket.title}" as ${status}${result ? `: ${result}` : ""}.]` });
    flows.raiseTrigger(tab.id, `ticket-${status}` as FlowTrigger, ticket);
  };

  /** Finishing or cancelling asks for the one-line solution or reason (optional). */
  const askTicketResult = (ticket: Ticket, status: TicketStatus) =>
    status === "open"
      ? (setTicketStatus(ticket, status), openTickets())
      : view.setOverlay({
          kind: "prompt",
          purpose: "ticket-result",
          ticket: ticket.id,
          status,
          title: `#${ticket.id} ${status === "done" ? "solution" : "reason for cancelling"} in one sentence (empty = none)`,
          editor: ed.setText(ticket.result),
        });

  return { allTickets, project, projectTickets, pendingTickets, historyTickets, projectSessions, reloadTickets, openTickets, setTicketStatus, askTicketResult };
}

export type Tickets = ReturnType<typeof useTickets>;
