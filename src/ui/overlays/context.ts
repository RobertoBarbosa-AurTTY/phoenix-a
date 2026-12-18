/**
 * What overlay renderers need to know. Renderers are pure: they turn an
 * Overlay plus this context into rows, and never touch state or files
 * (except the source preview, which reads the file it shows).
 */
import type { Agent } from "../../lib/agents.js";
import type { Flow } from "../../lib/flows.js";
import type { SessionNote } from "../../lib/sessionNotes.js";
import type { Ticket } from "../../lib/tickets.js";
import type { Theme } from "../../theme.js";
import type { PaletteAction } from "../app/types.js";

export interface OverlayContext {
  t: Theme;
  /** Current spinner frame, bumped while something is busy or an overlay animates. */
  spinner: string;
  /** Width available for chat content (inside its 2-column margins). */
  chatW: number;
  /** Width of the whole chat pane. */
  chatOuterW: number;
  /** Height of the chat pane, which the overlay covers. */
  chatH: number;
  /** Working directory of the active tab. */
  cwd: string;
  /** Project name (basename of cwd), used to filter tickets. */
  project: string;
  agents: Agent[];
  /** Id of the agent in use; undefined = the default concise style. */
  activeAgentId?: string;
  flows: Flow[];
  projectTickets: Ticket[];
  pendingTickets: Ticket[];
  /** Done and cancelled: the rest of the project's history. */
  historyTickets: Ticket[];
  /** Obsidian session notes of the project, newest first. */
  projectSessions: SessionNote[];
  /** Model of the active tab (for the model picker). */
  tabModel?: string;
  /** Palette entries matching the current query. */
  paletteFiltered: PaletteAction[];
}

/** Width of a regular (non-editor) overlay box and of its inside. */
export function boxWidths(ctx: OverlayContext): { boxW: number; inner: number } {
  const boxW = Math.min(72, ctx.chatOuterW - 4);
  return { boxW, inner: boxW - 4 };
}
