import { basename, isAbsolute, relative } from "node:path";
import type { TranscriptMessage } from "../claude/history.js";
import type { PlanLimits, SessionEvent } from "../claude/session.js";
import { withoutAsides } from "../lib/aside.js";
import type { Agent, AppState, Block, FlowBlock, DiffInfo, Mode, QueuedMessage, ReplyRef, Snapshot, Tab, Task, ToolBlock } from "./types.js";
import type { ImageThumb } from "../lib/image.js";
import { isDeepseekModel } from "../providers/deepseek.js";
import { ORCHESTRATOR, isOrchestrator } from "../providers/models.js";

export type Action =
  | { type: "session"; tabId: string; event: SessionEvent; extra?: SessionExtra }
  | { type: "undone"; tabId: string; toolIds: string[] }
  | { type: "patch-tool"; tabId: string; toolId: string; patch: Partial<ToolBlock> }
  | { type: "edit-text-block"; tabId: string; blockId: string; text: string; n: number }
  | { type: "add-context"; tabId: string; text: string }
  | { type: "send"; tabId: string; text: string; images?: ImageThumb[]; reply?: ReplyRef; aside?: boolean }
  /** The next in-context message is going out: drop every aside and the answer that followed it. */
  | { type: "drop-asides"; tabId: string; keepSession: boolean; resetContext: boolean }
  | { type: "queue"; tabId: string; item: QueuedMessage }
  | { type: "dequeue"; tabId: string }
  | { type: "shell"; tabId: string; command: string; output: string; exitCode: number }
  | { type: "notice"; tabId: string; text: string; tone: "info" | "error" }
  /** A Markdown message made by Phoenix itself (/spending, /req); `context` also goes to the model with the next message. */
  | { type: "add-report"; tabId: string; text: string; context?: string }
  | { type: "new-conversation"; tabId: string }
  /** Show a saved session and continue it (--resume) on the next message. */
  | { type: "open-conversation"; tabId: string; sessionId: string; messages: TranscriptMessage[] }
  /** The live session was too big: drop it and carry a short brief into the next one. */
  | { type: "roll-session"; tabId: string; brief: string; notice: string }
  | { type: "toggle-tool"; tabId: string; toolId: string }
  | { type: "permission-done"; tabId: string; allowed: boolean; always?: string }
  | { type: "set-mode"; tabId: string; mode: Mode }
  | { type: "set-model"; tabId: string; model?: string }
  | { type: "set-branch"; tabId: string; branch?: string }
  | { type: "set-unread"; tabId: string; unread: boolean }
  | { type: "set-context-files"; tabId: string; files: string[] }
  | { type: "add-tab"; tab: Tab }
  | { type: "close-tab"; tabId: string }
  | { type: "set-active"; index: number }
  | { type: "set-theme"; name: string }
  | { type: "toggle-sidebar" }
  | { type: "set-sidebar-mini"; mini: boolean }
  | { type: "set-redact"; on: boolean }
  | { type: "set-effort"; effort: string }
  | { type: "set-default-model"; model?: string }
  | { type: "toggle-details" }
  | { type: "set-commands"; commands: string[] }
  | { type: "set-limits"; limits: PlanLimits }
  | { type: "set-saved"; saved: number }
  | { type: "set-deepseek-balance"; usd: number }
  | { type: "add-cost"; tabId: string; usd: number }
  | { type: "set-agent"; agent?: string }
  | { type: "set-tickets"; on: boolean }
  | { type: "set-prune"; on: boolean }
  | { type: "set-free-used"; used: number }
  /** Settings that came from another computer through sync (lib/sync.ts SYNCED_SETTINGS). */
  | { type: "apply-synced"; settings: Partial<Pick<AppState, "theme" | "defaultModel" | "effort" | "details" | "agent" | "redact" | "tickets" | "prune">> }
  | { type: "add-flow"; tabId: string; block: Omit<FlowBlock, "id"> }
  | { type: "patch-flow"; tabId: string; id: string; patch: Partial<FlowBlock> };

/** Facts gathered outside the reducer (file reads) for a session event. */
export interface SessionExtra {
  diffs?: Record<string, DiffInfo>;
  snapshots?: Record<string, Snapshot>;
  after?: Record<string, string | null>;
}

let counter = 0;
const nextId = () => `b${++counter}`;

/** A tab in `cwd`; `model` is the tab's own model (each tab keeps its own: Claude, DeepSeek…). */
export function newTab(cwd: string, model?: string): Tab {
  return {
    id: `tab${++counter}`,
    cwd,
    modelOverride: model,
    name: basename(cwd) || cwd,
    blocks: [],
    busy: false,
    thinking: false,
    queue: [],
    pendingContext: [],
    mcp: [],
    slashCommands: [],
    contextFiles: [],
    tasks: [],
    tokensIn: 0,
    tokensOut: 0,
    cacheRead: 0,
    contextUsed: 0,
    contextWindow: 200_000,
    mode: "agent",
    alwaysAllow: [],
  };
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "add-tab":
      return { ...state, tabs: [...state.tabs, action.tab], active: state.tabs.length };
    case "close-tab": {
      if (state.tabs.length <= 1) return state;
      const closed = state.tabs.findIndex((t) => t.id === action.tabId);
      if (closed < 0) return state;
      const tabs = state.tabs.filter((t) => t.id !== action.tabId);
      // Closing a tab left of the active one shifts it down; keep the same tab active.
      const active = closed < state.active ? state.active - 1 : state.active;
      return { ...state, tabs, active: Math.min(active, tabs.length - 1) };
    }
    case "set-active":
      return action.index >= 0 && action.index < state.tabs.length ? { ...state, active: action.index } : state;
    case "set-theme":
      return { ...state, theme: action.name };
    case "toggle-sidebar":
      return { ...state, sidebar: !state.sidebar, sidebarMini: false };
    case "set-redact":
      return { ...state, redact: action.on };
    case "set-sidebar-mini":
      return { ...state, sidebar: true, sidebarMini: action.mini };
    case "set-effort":
      return { ...state, effort: action.effort };
    case "set-agent":
      return { ...state, agent: action.agent };
    case "set-tickets":
      return { ...state, tickets: action.on };
    case "set-prune":
      return { ...state, prune: action.on };
    case "set-free-used":
      return { ...state, freeUsed: action.used };
    case "apply-synced":
      return { ...state, ...action.settings };
    case "set-default-model":
      return { ...state, defaultModel: action.model };
    case "toggle-details":
      return { ...state, details: !state.details };
    case "set-commands":
      return { ...state, commands: action.commands };
    case "set-limits":
      return { ...state, limits: action.limits };
    case "set-saved":
      return { ...state, saved: action.saved };
    case "set-deepseek-balance":
      return { ...state, deepseekBalance: { usd: action.usd, at: Date.now() } };
    case "add-cost":
      return { ...state, tabs: state.tabs.map((t) => (t.id === action.tabId ? { ...t, costUsd: (t.costUsd ?? 0) + action.usd } : t)) };
  }
  return {
    ...state,
    tabs: state.tabs.map((t) => (t.id === action.tabId ? tabReducer(t, action) : t)),
  };
}

function tabReducer(tab: Tab, action: Action): Tab {
  switch (action.type) {
    case "send":
      return {
        ...tab,
        blocks: [
          ...tab.blocks,
          {
            kind: "user",
            id: nextId(),
            text: action.text,
            at: Date.now(),
            images: action.images,
            reply: action.reply,
            ...(action.aside ? { aside: true } : {}),
          },
        ],
        busy: true,
        thinking: true,
        // An aside must not eat notes that the next in-context message still needs.
        pendingContext: action.aside ? tab.pendingContext : [],
      };
    case "drop-asides": {
      const blocks = withoutAsides(tab.blocks);
      if (blocks.length === tab.blocks.length) return tab;
      return {
        ...tab,
        blocks: [...blocks, { kind: "notice", id: nextId(), text: "side questions removed from context", tone: "info" }],
        ...(action.keepSession ? {} : { sessionId: undefined }),
        ...(action.resetContext ? { contextUsed: 0 } : {}),
      };
    }
    case "queue":
      return { ...tab, queue: [...tab.queue, action.item] };
    case "dequeue":
      return { ...tab, queue: tab.queue.slice(1) };
    case "shell":
      return {
        ...tab,
        blocks: [
          ...tab.blocks,
          { kind: "shell", id: nextId(), command: action.command, output: action.output, exitCode: action.exitCode },
        ],
        pendingContext: [
          ...tab.pendingContext,
          `Output of \`${action.command}\` (exit code ${action.exitCode}):\n\`\`\`\n${action.output.slice(-8000)}\n\`\`\``,
        ],
      };
    case "add-flow":
      return { ...tab, blocks: [...tab.blocks, { ...action.block, id: nextId() }] };
    case "patch-flow":
      return { ...tab, blocks: tab.blocks.map((b) => (b.kind === "flow" && b.id === action.id ? { ...b, ...action.patch } : b)) };
    case "notice":
      return { ...tab, blocks: [...tab.blocks, { kind: "notice", id: nextId(), text: action.text, tone: action.tone }] };
    case "add-report":
      return {
        ...tab,
        blocks: [...tab.blocks, { kind: "text", id: nextId(), text: action.text, at: Date.now() }],
        pendingContext: action.context ? [...tab.pendingContext, action.context] : tab.pendingContext,
      };
    case "new-conversation":
    case "open-conversation":
      return {
        ...tab,
        pendingContext: [],
        sessionId: action.type === "open-conversation" ? action.sessionId : undefined,
        blocks:
          action.type === "open-conversation"
            ? action.messages.map((m): Block => (m.role === "user" ? { kind: "user", id: nextId(), text: m.text } : { kind: "text", id: nextId(), text: m.text }))
            : [],
        busy: false,
        thinking: false,
        permission: undefined,
        queue: [],
        tasks: [],
        tokensIn: 0,
        tokensOut: 0,
        cacheRead: 0,
        contextUsed: 0,
        foldedAt: undefined,
        foldedBrief: undefined,
        contextFiles: tab.contextFiles.filter((f) => f === "CLAUDE.md"),
      };
    case "roll-session": {
      // The old transcript is gone from the screen: the model only gets the brief, so the chat shows the same.
      const notice: Block = { kind: "notice", id: nextId(), text: action.notice, tone: "info" };
      return { ...tab, sessionId: undefined, contextUsed: 0, foldedAt: notice.id, foldedBrief: action.brief, blocks: [notice] };
    }
    case "toggle-tool":
      return mapTool(tab, action.toolId, (b) => ({ ...b, expanded: !b.expanded }));
    case "permission-done": {
      const p = tab.permission;
      if (!p) return tab;
      let next: Tab = {
        ...tab,
        permission: undefined,
        alwaysAllow: action.always ? [...tab.alwaysAllow, action.always] : tab.alwaysAllow,
      };
      if (!action.allowed) next = mapTool(next, p.toolUseId, (b) => ({ ...b, status: "denied" }));
      return next;
    }
    case "set-mode":
      return { ...tab, mode: action.mode };
    case "set-model":
      // The model the old session reported no longer applies; the next session reports its own.
      return { ...tab, modelOverride: action.model, model: undefined };
    case "set-branch":
      return { ...tab, branch: action.branch };
    case "set-unread":
      return { ...tab, unread: action.unread };
    case "set-context-files":
      return { ...tab, contextFiles: action.files };
    case "session":
      return sessionReducer(tab, action.event, action.extra ?? {});
    case "undone": {
      const ids = new Set(action.toolIds);
      return { ...tab, blocks: tab.blocks.map((b) => (b.kind === "tool" && ids.has(b.id) ? { ...b, undone: true } : b)) };
    }
    case "patch-tool":
      return mapTool(tab, action.toolId, (b) => ({ ...b, ...action.patch }));
    case "edit-text-block":
      return {
        ...tab,
        blocks: tab.blocks.map((b) =>
          b.kind === "text" && b.id === action.blockId
            ? { ...b, text: action.text, edited: [...new Set([...(b.edited ?? []), action.n])] }
            : b,
        ),
      };
    case "add-context":
      return { ...tab, pendingContext: [...tab.pendingContext, action.text] };
  }
  return tab;
}

function sessionReducer(tab: Tab, e: SessionEvent, extra: SessionExtra): Tab {
  const diffs = extra.diffs ?? {};
  // Blocks remember who answered, so the bubble names the right agent even after a model switch.
  // DeepSeek runs inside Claude Code, so only the model the session reported tells it apart.
  // (the free model reports SandBase's name, "deepseek/…").
  const agent: Agent | undefined = isDeepseekModel(tab.model) || tab.model?.startsWith("deepseek/") ? "deepseek" : undefined;
  const by = { ...(agent ? { agent } : {}), ...(tab.model ? { model: tab.model } : {}) };
  switch (e.type) {
    case "init":
      return {
        ...tab,
        sessionId: e.sessionId,
        model: e.model,
        mcp: e.mcpServers,
        slashCommands: e.slashCommands,
      };
    case "thinking":
      return { ...tab, thinking: true };
    case "message-start":
      return { ...tab, contextUsed: e.contextTokens, thinking: true };
    case "text-start":
      return { ...tab, thinking: false, blocks: [...tab.blocks, { kind: "text", id: e.key, text: "", at: Date.now(), ...by }] };
    case "text-delta": {
      const blocks = tab.blocks.slice();
      for (let i = blocks.length - 1; i >= 0; i--) {
        const b = blocks[i]!;
        if (b.kind === "text" && b.id === e.key) {
          blocks[i] = { ...b, text: b.text + e.text };
          return { ...tab, blocks };
        }
      }
      return { ...tab, blocks: [...blocks, { kind: "text", id: e.key, text: e.text, at: Date.now(), ...by }] };
    }
    case "tool-start":
      if (tab.blocks.some((b) => b.kind === "tool" && b.id === e.id)) return tab;
      return {
        ...tab,
        thinking: false,
        blocks: [
          ...tab.blocks,
          { kind: "tool", id: e.id, name: e.name, input: {}, status: "running", startedAt: Date.now(), expanded: false, ...by },
        ],
      };
    case "assistant": {
      let next = tab;
      for (const c of e.content) {
        if (c.type === "text" && !e.streamed && typeof c.text === "string" && c.text.trim()) {
          next = { ...next, blocks: [...next.blocks, { kind: "text", id: nextId(), text: c.text, at: Date.now(), ...by }] };
        } else if (c.type === "tool_use") {
          const tu = c as { id: string; name: string; input: Record<string, unknown> };
          const exists = next.blocks.some((b) => b.kind === "tool" && b.id === tu.id);
          const base: ToolBlock = {
            kind: "tool",
            id: tu.id,
            name: tu.name,
            input: tu.input ?? {},
            status: "running",
            startedAt: Date.now(),
            expanded: false,
            ...by,
          };
          const diff = diffs[tu.id];
          const snapshot = extra.snapshots?.[tu.id];
          const add = { ...(diff ? { diff } : {}), ...(snapshot ? { snapshot } : {}) };
          next = exists
            ? mapTool(next, tu.id, (b) => ({ ...b, input: tu.input ?? {}, ...add }))
            : { ...next, blocks: [...next.blocks, { ...base, ...add }] };
          next = trackTool(next, tu.name, tu.input ?? {});
        }
      }
      return next;
    }
    case "tool-result": {
      let next = mapTool(tab, e.toolUseId, (b) => ({
        ...b,
        status: b.status === "denied" ? "denied" : e.isError ? "error" : "ok",
        result: e.text,
        durationMs: Date.now() - b.startedAt,
        ...(b.snapshot && extra.after && e.toolUseId in extra.after
          ? { snapshot: { ...b.snapshot, after: extra.after[e.toolUseId] } }
          : {}),
      }));
      const tool = next.blocks.find((b): b is ToolBlock => b.kind === "tool" && b.id === e.toolUseId);
      if (tool?.name === "TaskCreate") {
        const id = e.text.match(/#(\d+)/)?.[1];
        const tasks = next.tasks.slice();
        const pending = tasks.findLastIndex((t) => !t.id && t.content === tool.input.subject);
        if (id && pending >= 0) tasks[pending] = { ...tasks[pending]!, id };
        next = { ...next, tasks };
      }
      return { ...next, thinking: true };
    }
    case "permission":
      return {
        ...tab,
        thinking: false,
        permission: {
          requestId: e.requestId,
          toolName: e.toolName,
          toolUseId: e.toolUseId,
          input: e.input,
          description: e.description,
        },
      };
    case "usage": {
      const u = e.usage;
      return {
        ...tab,
        tokensIn:
          tab.tokensIn +
          (u.input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0) +
          (u.cache_creation_input_tokens ?? 0),
        tokensOut: tab.tokensOut + (u.output_tokens ?? 0),
        cacheRead: (tab.cacheRead ?? 0) + (u.cache_read_input_tokens ?? 0),
      };
    }
    case "result": {
      const blocks =
        e.isError && e.text
          ? [...tab.blocks, { kind: "notice" as const, id: nextId(), text: e.text, tone: "error" as const }]
          : tab.blocks;
      return {
        ...tab,
        blocks: finishRunningTools(blocks),
        busy: false,
        thinking: false,
        permission: undefined,
        sessionId: e.sessionId || tab.sessionId,
        contextWindow: e.contextWindow ?? tab.contextWindow,
      };
    }
    case "limits":
    case "limits-report":
      return tab;
    case "exit": {
      if (!tab.busy && !e.error) return tab;
      const blocks: Block[] = e.error
        ? [...tab.blocks, { kind: "notice", id: nextId(), text: e.error, tone: "error" }]
        : tab.blocks;
      return { ...tab, blocks: finishRunningTools(blocks), busy: false, thinking: false, permission: undefined };
    }
  }
}

function finishRunningTools(blocks: Block[]): Block[] {
  return blocks.map((b) => (b.kind === "tool" && b.status === "running" ? { ...b, status: "error" } : b));
}

function mapTool(tab: Tab, id: string, fn: (b: ToolBlock) => ToolBlock): Tab {
  let changed = false;
  const blocks = tab.blocks.map((b) => {
    if (b.kind === "tool" && b.id === id) {
      changed = true;
      return fn(b);
    }
    return b;
  });
  return changed ? { ...tab, blocks } : tab;
}

/** Updates sidebar context files and tasks from a tool call. */
function trackTool(tab: Tab, name: string, input: Record<string, unknown>): Tab {
  let next = tab;
  const file = input.file_path ?? input.notebook_path;
  if (typeof file === "string") {
    const rel = isAbsolute(file) ? relative(tab.cwd, file) : file;
    const shown = rel.startsWith("..") ? file : rel;
    if (!next.contextFiles.includes(shown)) next = { ...next, contextFiles: [...next.contextFiles, shown] };
  }
  if (name === "TodoWrite" && Array.isArray(input.todos)) {
    const tasks: Task[] = (input.todos as { content?: string; status?: Task["status"] }[]).map((t) => ({
      content: t.content ?? "",
      status: t.status ?? "pending",
    }));
    next = { ...next, tasks };
  } else if (name === "TaskCreate" && typeof input.subject === "string") {
    next = { ...next, tasks: [...next.tasks, { content: input.subject, status: "pending" }] };
  } else if (name === "TaskUpdate" && input.taskId !== undefined) {
    const id = String(input.taskId);
    next = {
      ...next,
      tasks: next.tasks
        .filter((t) => !(t.id === id && input.status === "deleted"))
        .map((t) =>
          t.id === id
            ? {
                ...t,
                status: (input.status as Task["status"]) ?? t.status,
                content: typeof input.subject === "string" ? input.subject : t.content,
              }
            : t,
        ),
    };
  }
  return next;
}

/**
 * The model a tab talks to: its own choice, else the agent's, else the app default.
 * Every place that needs "which backend is this tab on" must use this, so they agree.
 */
/**
 * Every tab runs on DeepClaude (the orchestrator): the tab may pick its Opus variant; any other saved,
 * synced or agent model is ignored.
 */
export function tabModel(tab: Tab, _state: Pick<AppState, "defaultModel">, _agentModel?: string): string | undefined {
  return isOrchestrator(tab.modelOverride) ? tab.modelOverride : ORCHESTRATOR;
}
