import type { McpServer } from "../claude/session.js";
import type { ImageAttachment, ImageThumb } from "../lib/image.js";

/** A reply aimed at one earlier message, the way WhatsApp quotes the message you swipe. */
export interface ReplyRef {
  /** Block id in this conversation; empty when the quote was restored from the session file. */
  blockId: string;
  /** Who wrote it: "você", or the agent name shown on the bubble. */
  author: string;
  /** Short plain excerpt. It is what the model sees, so it knows which message the question is about. */
  excerpt: string;
}

export interface QueuedMessage {
  text: string;
  images?: ImageAttachment[];
  reply?: ReplyRef;
}

export type ToolStatus = "running" | "ok" | "error" | "denied";

export interface DiffInfo {
  file: string;
  startLine: number;
  before?: string;
  removed: string[];
  added: string[];
  after?: string;
  hidden: number;
}

/** Who answered, when it was not Claude. */
export type Agent = "grok" | "copilot" | "deepseek";

export type Block =
  | { kind: "user"; id: string; text: string; at?: number; images?: ImageThumb[]; reply?: ReplyRef }
  | { kind: "text"; id: string; text: string; at?: number; edited?: number[]; agent?: Agent }
  | {
      kind: "tool";
      id: string;
      name: string;
      input: Record<string, unknown>;
      status: ToolStatus;
      result?: string;
      startedAt: number;
      durationMs?: number;
      expanded: boolean;
      diff?: DiffInfo;
      /** File contents around an edit, so the turn can be undone. */
      snapshot?: Snapshot;
      undone?: boolean;
      agent?: Agent;
    }
  | { kind: "shell"; id: string; command: string; output: string; exitCode: number }
  | { kind: "notice"; id: string; text: string; tone: "info" | "error" }
  | FlowBlock;

export type FlowStepStatus = "pending" | "running" | "ok" | "fail" | "skipped";

export interface FlowStep {
  text: string;
  shell: boolean;
  status: FlowStepStatus;
  /** Output tail of a shell step. */
  output?: string;
}

/** An orchestration run in the chat: asks first, then shows each step's progress. */
export interface FlowBlock {
  kind: "flow";
  id: string;
  flowId: string;
  name: string;
  /** What fired it, e.g. "ticket #3 finalizado" or "manual". */
  reason: string;
  ticket?: { id: number; title: string };
  state: "ask" | "running" | "done" | "failed" | "skipped";
  steps: FlowStep[];
}

export type ToolBlock = Extract<Block, { kind: "tool" }>;

export interface Snapshot {
  path: string;
  /** null: the file did not exist before. */
  before: string | null;
  /** Set once the tool succeeded; undefined while it has not run. */
  after?: string | null;
}

export interface Permission {
  requestId: string;
  toolName: string;
  toolUseId: string;
  input: Record<string, unknown>;
  description?: string;
}

export interface Task {
  id?: string;
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface Conversation {
  id: string;
  file: string;
  title: string;
  mtime: number;
  messages: number;
}

export type Mode = "agent" | "chat";

export interface Tab {
  id: string;
  cwd: string;
  name: string;
  sessionId?: string;
  blocks: Block[];
  busy: boolean;
  thinking: boolean;
  permission?: Permission;
  queue: QueuedMessage[];
  pendingContext: string[];
  model?: string;
  modelOverride?: string;
  mcp: McpServer[];
  slashCommands: string[];
  contextFiles: string[];
  tasks: Task[];
  tokensIn: number;
  tokensOut: number;
  /** Prompt tokens served from the provider's cache (a hit); 0 where the provider has none. */
  cacheRead: number;
  /** Estimated USD this conversation spent on DeepSeek (Claude, Grok and Copilot are plans, not counted). */
  costUsd?: number;
  contextUsed: number;
  contextWindow: number;
  /** Last block already folded into a fresh session. Later blocks are the live era. */
  foldedAt?: string;
  /** Brief the live session was started with, so the next fold stays one short line. */
  foldedBrief?: string;
  branch?: string;
  mode: Mode;
  alwaysAllow: string[];
  conversations: Conversation[];
  /** Finished or needs attention while you were looking elsewhere. */
  unread?: boolean;
}

export interface AppState {
  tabs: Tab[];
  active: number;
  theme: string;
  sidebar: boolean;
  /** Model for tabs without their own /modelo choice. */
  defaultModel?: string;
  effort: string;
  /** Show every tool call and in-between message instead of one folded line. */
  details: boolean;
  /** Slash commands Claude Code reported last time, so completion works before the first message. */
  commands: string[];
  limits?: import("../claude/session.js").PlanLimits;
  /** Grok plan usage, shown when the active model is Grok. */
  grokLimits?: import("../claude/session.js").PlanLimits;
  /** DeepSeek account balance in USD, as its API last reported it. */
  deepseekBalance?: { usd: number; at: number };
  /** Estimated tokens the triagem MCP kept out of Claude today. */
  saved?: number;
  sidebarMini?: boolean;
  /** Mask secrets and personal data before anything is sent (default on). */
  redact: boolean;
  /** Custom agent id (agentes/<id>.md); undefined = default concise style. */
  agent?: string;
  /** Claude records demands as tickets in the vault (default on). */
  tickets: boolean;
  /** Prune old tool outputs on providers without a prompt cache (default on). */
  prune: boolean;
  /** Model calls already made today on SandBase free (UTC day). Shown when that model is in use. */
  freeUsed?: number;
}
