/**
 * Types shared by the App's hooks, input routers and overlays.
 *
 * Everything here is UI-only state: what has the keyboard, which modal box is
 * open. Conversation data lives in `state/types.ts` and goes through the reducer.
 */
import type { Key } from "ink";
import type { ClaudeSession } from "../../claude/session.js";
import type { AcpSession } from "../../providers/acp.js";
import type { TicketStatus } from "../../lib/tickets.js";
import type { CodeEdit } from "../../view/codeEdit.js";
import type * as ed from "../editor.js";

/** A running backend for one tab: Claude Code (`claude -p`) or an ACP agent (Grok, Copilot). */
export type Session = ClaudeSession | AcpSession;

/** The key info Ink's useInput hands to its callback. */
export type InkKey = Key;

/** The pane that receives keys when no overlay is open; `tab` cycles through them. */
export type Focus = "input" | "chat" | "sidebar" | "logs";

/** What a one-line prompt overlay is asking for; decides what ⏎ does with the text. */
export type PromptPurpose = "new-tab" | "model" | "secret" | "new-agent" | "new-ticket" | "ticket-result" | "new-flow" | "deepseek-key" | "sandbase-key";

/** Where the .md file editor returns on esc (and which list it reloads on save). */
export type FileEditorBack = "agents" | "tickets" | "flows";

/** A modal box drawn over the chat pane. While one is open it owns the keyboard. */
export type Overlay =
  | { kind: "palette"; query: string; index: number }
  | { kind: "help" }
  /** Preview of the code at a stack-trace location. */
  | { kind: "source"; path: string; line: number }
  | { kind: "prompt"; purpose: PromptPurpose; ticket?: number; status?: TicketStatus; title: string; editor: ed.Editor; error?: string; name?: string }
  /** Model picker for the active tab: MODEL_CHOICES, then "outro…" (type a name). */
  | { kind: "models"; index: number }
  /** Agent picker: index 0 is the default style, then loadAgents order. */
  | { kind: "agents"; index: number }
  /** Tickets of the current project; `all` also shows finished and cancelled ones. */
  | { kind: "tickets"; index: number; all: boolean }
  /** A .md file (agent, ticket or flow) open in the code editor; esc goes back to its list. */
  | { kind: "agent-edit"; ce: Omit<CodeEdit, "target">; path: string; back: FileEditorBack }
  /** Orchestration flows: run a manual one, edit or create. */
  | { kind: "flows"; index: number };

export type FileEditorOverlay = Extract<Overlay, { kind: "agent-edit" }>;

/** An entry of the ctrl+k command palette. */
export interface PaletteAction {
  label: string;
  detail?: string;
  run: () => void;
}
