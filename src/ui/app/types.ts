/**
 * Types shared by the App's hooks, input routers and overlays.
 *
 * Everything here is UI-only state: what has the keyboard, which modal box is
 * open. Conversation data lives in `state/types.ts` and goes through the reducer.
 */
import type { Key } from "ink";
import type { ClaudeSession } from "../../claude/session.js";
import type { History } from "../../lib/history.js";
import type { Note } from "../../lib/notes.js";
import type { Dashboard } from "../../lib/dashboard.js";
import type { TicketStatus } from "../../lib/tickets.js";
import type { CodeEdit } from "../../view/codeEdit.js";
import type * as ed from "../editor.js";

/** A running backend for one tab: Claude Code (`claude -p`). */
export type Session = ClaudeSession;

/** The key info Ink's useInput hands to its callback. */
export type InkKey = Key;

/** The pane that receives keys when no overlay is open; `tab` cycles through them. */
export type Focus = "input" | "chat" | "sidebar" | "logs";

/** What a one-line prompt overlay is asking for; decides what ⏎ does with the text. */
export type PromptPurpose = "new-tab" | "model" | "secret" | "new-agent" | "new-ticket" | "ticket-result" | "new-flow" | "deepseek-key" | "sandbase-key" | "new-note";

/** Where the .md file editor returns on esc (and which list it reloads on save). */
export type FileEditorBack = "agents" | "tickets" | "flows";

/** A modal box drawn over the chat pane. While one is open it owns the keyboard. */
export type Overlay =
  | { kind: "palette"; query: string; index: number }
  | { kind: "help" }
  /** /usage (or a click on the plan gauge): Claude Code's report, fetched apart from the chat; no text = loading. */
  | { kind: "usage"; text?: string; error?: string }
  /** ctrl+d: today's usage per backend, computed when it opens. */
  | { kind: "dashboard"; data: Dashboard }
  /** ctrl+h (or ctrl+backspace): today's requests of every AI, with time and place. */
  | { kind: "history"; data: History; scroll: number }
  /** Preview of the code at a stack-trace location. */
  | { kind: "source"; path: string; line: number }
  | { kind: "prompt"; purpose: PromptPurpose; ticket?: number; status?: TicketStatus; title: string; editor: ed.Editor; error?: string; name?: string }
  /** Model picker for the active tab: MODEL_CHOICES, then "other…" (type a name). */
  | { kind: "models"; index: number }
  /** Agent picker: index 0 is the default style, then loadAgents order. */
  | { kind: "agents"; index: number }
  /** Tickets of the current project; `all` shows the history (done + cancelled) instead of only open. */
  | { kind: "tickets"; index: number; all: boolean }
  /** A .md file (agent, ticket or flow) open in the code editor; esc goes back to its list. */
  | { kind: "agent-edit"; ce: Omit<CodeEdit, "target">; path: string; back: FileEditorBack }
  /** Flows: run a manual one, edit or create. */
  | { kind: "flows"; index: number }
  /** Notes list (ctrl+p): newest first, Enter opens the note in the editor. */
  | { kind: "notes"; index: number; list: Note[] }
  /** A note open in the editor; esc saves if changed and returns to the list. */
  | { kind: "note-edit"; path: string; title: string; ce: Omit<CodeEdit, "target">; busy?: boolean; before?: string; error?: string }
  /** ctrl+r: git pull/build progress while the UI stays open; nothing closes it. */
  | { kind: "restart"; msg: string };

export type FileEditorOverlay = Extract<Overlay, { kind: "agent-edit" }>;

/** An entry of the ctrl+k command palette. */
export interface PaletteAction {
  label: string;
  detail?: string;
  run: () => void;
}
