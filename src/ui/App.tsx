import { spawn } from "node:child_process";
import { I } from "./icons.js";
import { appendFileSync, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";
import type { EventEmitter } from "node:events";
import { Box, useApp, useInput, usePaste, useStdin, useWindowSize } from "ink";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { computeDiff } from "../claude/diff.js";
import { listConversations, loadConversation } from "../claude/history.js";
import { ClaudeSession, type SessionEvent, type UserContent } from "../claude/session.js";
import { grokUsage, isGrokModel } from "../providers/grok.js";
import type { AcpSession } from "../providers/acp.js";
import { acpProviderFor, newAcpSession, sessionAgent } from "../providers/index.js";
import { clipboardImage, clipboardText, humanBytes, type ImageAttachment } from "../lib/image.js";
import {
  expandHome,
  gitBranch,
  hasClaudeMd,
  projectFiles,
  CONCISE_PROMPT,
  UI_PROMPT,
  runShell,
  saveConfig,
  savedToday,
} from "../lib/system.js";
import { type Action, newTab, reducer, type SessionExtra } from "../state/reducer.js";
import type { AppState, Block, FlowBlock, Tab, ToolBlock } from "../state/types.js";
import { type Row, type Seg, blankRow, fit, width as textWidth } from "../text/segments.js";
import { themeByName, themes } from "../theme.js";
import { copyToClipboard } from "../lib/clipboard.js";
import { notify } from "../lib/notify.js";
import { addSecret, redact } from "../lib/redact.js";
import { LogStream, dockerContainers } from "../lib/logs.js";
import { findRefs, readLines, shortPath } from "../lib/sourceRefs.js";
import { type LogsView, logsRows, shownLines } from "../view/logsRows.js";
import { highlight } from "../text/highlight.js";
import { type MouseEvent, term } from "../lib/terminal.js";
import { copyStore } from "../text/markdown.js";
import { buildChat } from "../view/chatRows.js";
import { type Point, type Selection, highlightSegs, selectedCols, selectionText } from "../view/selection.js";
import { type CodeEdit, codeBlockAt, codeEditorRows, langOf, replaceCodeBlock } from "../view/codeEdit.js";
import { type Agent, agentId, createAgent, loadAgents } from "../lib/agents.js";
import { type Flow, type FlowTrigger, TRIGGER_LABEL, createFlow, flowsPrompt, loadFlows } from "../lib/flows.js";
import { TICKETS_PROMPT, type Ticket, type TicketStatus, formatDuration, listTickets, openTicket, parseWhen, shortWhen, ticketStats, ticketsDir, updateTicket } from "../lib/tickets.js";
import type { DiffInfo } from "../state/types.js";
import {
  boxRows,
  headerRows,
  hint,
  inputRows,
  type ListItem,
  listRows,
  paragraph,
  statusRow,
} from "./chrome.js";
import * as ed from "./editor.js";
import { Rows } from "./RowLine.js";
import { MINI_WIDTH, buildMiniSidebar, buildSidebar, sidebarItems } from "./sidebarRows.js";

type Session = ClaudeSession | AcpSession;

const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
/** Grok's and Copilot's spinner: braille dots chasing round, in place of Claude's ✻. */
const ACP_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

type Focus = "input" | "chat" | "sidebar" | "logs";
type Overlay =
  | { kind: "palette"; query: string; index: number }
  | { kind: "help" }
  | { kind: "source"; path: string; line: number }
  | { kind: "prompt"; purpose: "new-tab" | "model" | "secret" | "new-agent" | "new-ticket" | "ticket-result" | "new-flow"; ticket?: number; status?: TicketStatus; title: string; editor: ed.Editor; error?: string; name?: string }
  /** Agent picker: index 0 is the default style, then loadAgents order. */
  | { kind: "agents"; index: number }
  /** Tickets of the current project; `all` also shows finished and cancelled ones. */
  | { kind: "tickets"; index: number; all: boolean }
  /** A .md file (agent or ticket) open in the code editor; esc goes back to its list. */
  | { kind: "agent-edit"; ce: Omit<CodeEdit, "target">; path: string; back: "agents" | "tickets" | "flows" }
  /** Orchestration flows: run a manual one, edit or create. */
  | { kind: "flows"; index: number };

interface Command {
  name: string;
  description: string;
}

const LOCAL_COMMANDS: Command[] = [
  { name: "nova", description: "começa uma conversa nova" },
  { name: "filtro", description: "liga/desliga a máscara de segredos e dados pessoais (LGPD)" },
  { name: "logs", description: "painel de logs: /logs <container> ou /logs <comando>" },
  { name: "chat", description: "modo CHAT: só conversa, sem ferramentas" },
  { name: "agente", description: "modo AGENTE: lê, edita e roda comandos" },
  { name: "agentes", description: "escolhe o agente (foco, analítico, tutor…) ou edita o .md dele · ^g" },
  { name: "tickets", description: "tickets de demanda no Obsidian: pendentes, finalizar, cancelar · /tickets on|off" },
  { name: "orquestracao", description: "regras e fluxos para todo agente (ex.: ao finalizar → testes → commit → push)" },
  { name: "modelo", description: "troca o modelo (ex.: /modelo sonnet, /modelo grok, /modelo copilot)" },
  { name: "segredo", description: "informa uma senha/token num popup, sem passar pelo chat (ex.: /segredo DB_SENHA)" },
  { name: "esforco", description: "nível de raciocínio: low (econômico), medium, high" },
  { name: "detalhes", description: "mostra/recolhe as etapas de processamento" },
  { name: "tema", description: "troca o tema de cores" },
  { name: "aba", description: "abre uma aba em outro diretório" },
  { name: "fechar", description: "fecha a aba atual" },
  { name: "painel", description: "mostra/oculta o painel lateral" },
  { name: "ajuda", description: "atalhos de teclado" },
  { name: "sair", description: "fecha o Phoenix A" },
];

/** Claude Code commands that work in this mode, with descriptions; others come from the CLI. */
const CLAUDE_COMMANDS: Record<string, string> = {
  usage: "uso do plano e limites",
  context: "quanto do contexto está ocupado",
  compact: "resume a conversa para liberar contexto",
  cost: "custo e tokens da sessão",
  init: "cria um CLAUDE.md para o projeto",
  review: "revisa um pull request",
  "security-review": "revisão de segurança das mudanças",
  "release-notes": "novidades do Claude Code",
};

const F1 = /^\x1b(OP|\[11~|\[\[A|\[1?P|\[1;\d+P)$/;

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function editedPath(cwd: string, tool: string, input: Record<string, unknown>): string | undefined {
  if (!EDIT_TOOLS.has(tool)) return undefined;
  const p = input.file_path ?? input.notebook_path;
  if (typeof p !== "string" || !p) return undefined;
  return isAbsolute(p) ? p : resolve(cwd, p);
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** The text/tool blocks of the Claude turn that starts at `firstId`. */
function turnBlocks(blocks: Block[], firstId: string): Block[] {
  const start = blocks.findIndex((b) => b.id === firstId);
  if (start < 0) return [];
  const out: Block[] = [];
  for (const b of blocks.slice(start)) {
    if (b.kind !== "text" && b.kind !== "tool") break;
    out.push(b);
  }
  return out;
}

interface Hit {
  y: number;
  x0: number;
  x1: number;
  action: string;
  wholeRow: boolean;
}

/** Records where each clickable segment/row of `rows` lands on screen. */
function collectHits(hits: Hit[], rows: Row[], x0: number, y0: number, w: number): void {
  rows.forEach((row, i) => {
    const y = y0 + i;
    let x = x0;
    for (const seg of fit(row.segs, w)) {
      const sw = textWidth(seg.text);
      if (seg.action) hits.push({ y, x0: x, x1: x + sw, action: seg.action, wholeRow: false });
      x += sw;
    }
    if (row.action) hits.push({ y, x0, x1: x0 + w, action: row.action, wholeRow: true });
  });
}

function findHit(hits: Hit[], x: number, y: number): Hit | undefined {
  const here = hits.filter((h) => h.y === y && x >= h.x0 && x < h.x1);
  return here.find((h) => !h.wholeRow) ?? here[0];
}

export function App({ initial, mouse }: { initial: AppState; mouse?: EventEmitter }) {
  const { exit } = useApp();
  const { columns, rows: termRows } = useWindowSize();
  const [state, dispatch] = useReducer(reducer, initial);
  const stateRef = useRef(state);
  stateRef.current = state;
  const sessions = useRef(new Map<string, Session>());

  const [focus, setFocus] = useState<Focus>("input");
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [editor, setEditor] = useState<ed.Editor>(ed.emptyEditor);
  const drafts = useRef(new Map<string, ed.Editor>());
  const [editingPermission, setEditingPermission] = useState(false);
  const [sidebarCursor, setSidebarCursor] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState<number | undefined>(undefined);
  const [confirmClear, setConfirmClear] = useState(false);
  const [search, setSearch] = useState<string | undefined>(undefined);
  const [selectedTool, setSelectedTool] = useState<string | undefined>(undefined);
  const [scroll, setScroll] = useState(0);
  const [frame, setFrame] = useState(0);
  const [copied, setCopied] = useState<string | undefined>(undefined);
  /** Text selected by dragging in the chat; the anchor is where the button went down. */
  const [selection, setSelection] = useState<Selection | undefined>(undefined);
  const selAnchor = useRef<Point | undefined>(undefined);
  const [attachments, setAttachments] = useState<Record<string, ImageAttachment[]>>({});
  const logsRef = useRef<LogStream | undefined>(undefined);
  const [, setLogsTick] = useState(0);
  const [logsView, setLogsView] = useState<LogsView>({ errorsOnly: false, scroll: 0, focused: false });
  const [containers, setContainers] = useState<string[]>([]);
  // With Grok as the model, the usage bar shows its weekly pool from the start.
  useEffect(() => {
    if (isGrokModel(state.defaultModel)) grokUsage().then((limits) => limits && dispatch({ type: "set-limits", limits }));
  }, [state.defaultModel]);

  useEffect(() => {
    dockerContainers().then(setContainers);
    return () => logsRef.current?.stop();
  }, []);
  const [codeEditState, setCodeEditState] = useState<{ tabId: string; ce: CodeEdit } | undefined>(undefined);
  /** Bumped after an agent file is saved or created, so the list is read again. */
  const [agentsVersion, setAgentsVersion] = useState(0);
  /** Bumped when tickets may have changed (Claude's tools, a turn ending, an edit here). */
  const [ticketsVersion, setTicketsVersion] = useState(0);
  const [flowsVersion, setFlowsVersion] = useState(0);
  /** Hooks onEvent (a stable callback) calls into the current render: ticket events and turn ends. */
  const flowRef = useRef<{ ticketEvent: (tabId: string, text: string) => void; turnEnd: (tabId: string, ok: boolean) => void }>({
    ticketEvent: () => {},
    turnEnd: () => {},
  });
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const toggleGroup = (action: string) =>
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(action)) next.delete(action);
      else next.add(action);
      return next;
    });
  const hitsRef = useRef<Hit[]>([]);
  const focusedRef = useRef(true);
  const mouseRef = useRef<(e: MouseEvent) => void>(() => {});
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [dismissed, setDismissed] = useState<string | undefined>(undefined);
  const [files, setFiles] = useState<string[]>([]);
  const history = useRef<string[]>([]);
  const historyPos = useRef(-1);

  const theme = themeByName(state.theme);
  const tab = state.tabs[state.active]!;
  // The active tab talks to Grok or Copilot: its mark, spinner and wording replace Claude's.
  const acpActive = acpProviderFor(tab.modelOverride ?? state.defaultModel);
  const frames = acpActive ? ACP_FRAMES : FRAMES;
  const t = theme;

  // ----------------------------------------------------------- effects

  const anyBusy = state.tabs.some((x) => x.busy);
  const welcome = tab.blocks.length === 0; // the welcome mascot is animated too
  useEffect(() => {
    if (!anyBusy && !welcome) return;
    const id = setInterval(() => setFrame((f) => f + 1), 120);
    return () => clearInterval(id);
  }, [anyBusy, welcome]);

  const refreshTab = useCallback((target: Tab) => {
    listConversations(target.cwd).then((list) => dispatch({ type: "set-conversations", tabId: target.id, list }));
    gitBranch(target.cwd).then((branch) => dispatch({ type: "set-branch", tabId: target.id, branch }));
    if (hasClaudeMd(target.cwd) && !target.contextFiles.includes("CLAUDE.md")) {
      dispatch({ type: "set-context-files", tabId: target.id, files: ["CLAUDE.md", ...target.contextFiles] });
    }
  }, []);

  useEffect(() => {
    savedToday().then((saved) => dispatch({ type: "set-saved", saved }));
  }, []);

  useEffect(() => {
    for (const x of stateRef.current.tabs) refreshTab(x);
    const all = sessions.current;
    return () => {
      for (const s of all.values()) s.stop();
    };
  }, [refreshTab]);

  useEffect(() => {
    saveConfig({
      theme: state.theme,
      sidebar: state.sidebar,
      sidebarMini: state.sidebarMini,
      redact: state.redact,
      tabs: state.tabs.map((x) => x.cwd),
      model: state.defaultModel,
      effort: state.effort,
      details: state.details,
      commands: state.commands,
      limits: state.limits,
      agent: state.agent,
      tickets: state.tickets,
    });
  }, [state.tickets, state.theme, state.sidebar, state.sidebarMini, state.redact, state.tabs.length, state.defaultModel, state.effort, state.details, state.commands, state.limits, state.agent]);

  // `@` completion needs the file list of the active tab.
  const token = ed.activeToken(editor);
  useEffect(() => {
    if (token?.kind === "@") projectFiles(tab.cwd).then(setFiles);
  }, [token?.kind, tab.cwd]);

  useEffect(() => {
    if (!mouse) return;
    const onMouse = (e: MouseEvent) => mouseRef.current(e);
    const onFocus = (focused: boolean) => {
      if (process.env.CTUI_DEBUG) appendFileSync(process.env.CTUI_DEBUG, JSON.stringify({ focus: focused }) + "\n");
      focusedRef.current = focused;
      const app = stateRef.current;
      const active = app.tabs[app.active];
      if (focused && active?.unread) dispatch({ type: "set-unread", tabId: active.id, unread: false });
    };
    mouse.on("mouse", onMouse);
    mouse.on("focus", onFocus);
    return () => {
      mouse.off("mouse", onMouse);
      mouse.off("focus", onFocus);
    };
  }, [mouse]);

  useEffect(() => {
    process.stdout.write(term.background(theme.bg));
  }, [theme.bg]);

  // F1 is not exposed by useInput, so read it from raw stdin.
  const { stdin } = useStdin();
  useEffect(() => {
    const onData = (d: Buffer) => {
      if (F1.test(d.toString())) setOverlay((o) => (o?.kind === "help" ? null : { kind: "help" }));
    };
    stdin.on("data", onData);
    return () => {
      stdin.off("data", onData);
    };
  }, [stdin]);

  // ----------------------------------------------------------- sessions

  const findTab = (id: string) => stateRef.current.tabs.find((x) => x.id === id);

  const onEvent = useCallback((tabId: string, session: Session, event: SessionEvent) => {
    const current = findTab(tabId);
    if (!current) return;
    if (event.type === "result" || event.type === "tool-result") setTicketsVersion((v) => v + 1);

    if (event.type === "permission" && current.alwaysAllow.includes(event.toolName)) {
      session.respond(event.requestId, { behavior: "allow", updatedInput: event.input });
      return;
    }
    attention(current, event);
    const extra: SessionExtra = {};
    if (event.type === "assistant") {
      for (const c of event.content) {
        if (c.type !== "tool_use") continue;
        const tu = c as { id: string; name: string; input: Record<string, unknown> };
        const diff = computeDiff(current.cwd, tu.name, tu.input ?? {});
        if (diff) (extra.diffs ??= {})[tu.id] = diff;
        const path = editedPath(current.cwd, tu.name, tu.input ?? {});
        if (path) (extra.snapshots ??= {})[tu.id] = { path, before: readOrNull(path) };
      }
    }
    if (event.type === "tool-result" && !event.isError) {
      const tool = current.blocks.find((b): b is ToolBlock => b.kind === "tool" && b.id === event.toolUseId);
      if (tool?.snapshot) extra.after = { [tool.id]: readOrNull(tool.snapshot.path) };
      if (tool?.name.startsWith("mcp__triagem__")) savedToday().then((saved) => dispatch({ type: "set-saved", saved }));
      if (tool?.name.startsWith("mcp__tickets__")) flowRef.current.ticketEvent(tabId, event.text);
    }
    dispatch({ type: "session", tabId, event, extra });
    if (event.type === "limits") {
      dispatch({ type: "set-limits", limits: event.limits });
      return;
    }
    // Grok and Copilot offer no slash commands here; an empty list must not wipe Claude's.
    if (event.type === "init" && event.slashCommands.length && event.slashCommands.join() !== stateRef.current.commands.join()) {
      dispatch({ type: "set-commands", commands: event.slashCommands });
    }

    if (event.type === "result") {
      refreshTab(current);
      flowRef.current.turnEnd(tabId, !event.isError);
      setTimeout(() => flushQueue(tabId), 0);
    }
    if (event.type === "exit" && event.error) flowRef.current.turnEnd(tabId, false);
    if (event.type === "exit" && sessions.current.get(tabId) === session && !session.running) {
      sessions.current.delete(tabId);
      setTimeout(() => flushQueue(tabId), 0);
    }
  }, []);

  /** Tells you, outside the window or tab, that Claude finished or is waiting on you. */
  function attention(target: Tab, event: SessionEvent) {
    const app = stateRef.current;
    const looking = focusedRef.current && app.tabs[app.active]?.id === target.id;
    if (process.env.CTUI_DEBUG && (event.type === "result" || event.type === "permission")) {
      appendFileSync(process.env.CTUI_DEBUG, JSON.stringify({ attention: event.type, looking }) + "\n");
    }
    if (looking) return;
    if (event.type === "permission") {
      const what = typeof event.input.file_path === "string" ? event.input.file_path.split("/").pop() : event.description ?? "";
      notify(`Phoenix A · ${target.name}`, `Pedindo permissão: ${event.toolName} ${what}`.trim(), true);
      dispatch({ type: "set-unread", tabId: target.id, unread: true });
    } else if (event.type === "result") {
      const last = [...target.blocks].reverse().find((b) => b.kind === "text");
      const line = last && last.kind === "text" ? last.text.replace(/[#*`>|]/g, "").trim().split("\n")[0] ?? "" : "";
      notify(`Phoenix A · ${target.name}`, event.isError ? "Terminou com erro" : line || "Resposta pronta");
      dispatch({ type: "set-unread", tabId: target.id, unread: true });
    } else if (event.type === "exit" && event.error) {
      notify(`Phoenix A · ${target.name}`, `Erro: ${event.error}`, true);
    }
  }

  /**
   * Restores the files Claude edited in a turn, newest edit first. A file that
   * changed again afterwards (by you or anything else) is left alone.
   */
  function undoTurn(firstId: string) {
    if (tab.busy) return notice("espere a resposta terminar para desfazer");
    const edits = turnBlocks(tab.blocks, firstId)
      .filter((b): b is ToolBlock => b.kind === "tool" && b.status === "ok" && !b.undone && b.snapshot?.after !== undefined)
      .reverse();
    const restored: string[] = [];
    const skipped: string[] = [];
    const done: string[] = [];
    for (const b of edits) {
      const snap = b.snapshot!;
      const shown = relative(tab.cwd, snap.path).startsWith("..") ? snap.path : relative(tab.cwd, snap.path);
      if (readOrNull(snap.path) !== snap.after) {
        skipped.push(shown);
        continue;
      }
      try {
        if (snap.before === null) unlinkSync(snap.path);
        else writeFileSync(snap.path, snap.before);
        done.push(b.id);
        if (!restored.includes(shown)) restored.push(shown);
      } catch (err) {
        skipped.push(`${shown} (${(err as Error).message})`);
      }
    }
    if (done.length) {
      dispatch({ type: "undone", tabId: tab.id, toolIds: done });
      dispatch({
        type: "add-context",
        tabId: tab.id,
        text: `[O usuário desfez suas últimas alterações; estes arquivos voltaram ao estado anterior: ${restored.join(", ")}]`,
      });
      notice(`${I.undo} desfeito: ${restored.join(", ")}`);
    }
    if (skipped.length) notice(`não desfiz (o arquivo mudou depois): ${skipped.join(", ")}`, "error");
  }

  const getSession = (target: Tab): Session => {
    let s = sessions.current.get(target.id);
    if (!s || !s.running) {
      s?.stop();
      const app = stateRef.current;
      // Read the agent file now, so edits saved since the last start apply.
      const agent = app.agent ? loadAgents(target.cwd).find((a) => a.id === app.agent) : undefined;
      const model = target.modelOverride ?? agent?.model ?? app.defaultModel;
      const acp = acpProviderFor(model);
      const session = acp ? newAcpSession(acp, { cwd: target.cwd, model, resume: target.sessionId }) : new ClaudeSession({
        cwd: target.cwd,
        // A Grok or Copilot conversation id means nothing to Claude: it starts its own.
        resume: sessionAgent(target.sessionId) ? undefined : target.sessionId,
        model,
        effort: agent?.effort ?? app.effort,
        chatMode: target.mode === "chat",
        appendSystemPrompt: [
          agent ? `${UI_PROMPT}\n\n${agent.prompt}` : CONCISE_PROMPT,
          app.tickets ? TICKETS_PROMPT : "",
          flowsPrompt(loadFlows(target.cwd)),
        ].filter(Boolean).join("\n\n"),
        tickets: app.tickets,
        protectSecrets: app.redact,
      });
      session.subscribe((e) => onEvent(target.id, session, e));
      sessions.current.set(target.id, session);
      s = session;
    }
    return s;
  };

  const stopSession = (tabId: string) => {
    sessions.current.get(tabId)?.stop();
    sessions.current.delete(tabId);
  };

  const send = (target: Tab, text: string, images: ImageAttachment[] = []) => {
    let full = target.pendingContext.length ? `${target.pendingContext.join("\n\n")}\n\n${text}` : text;
    if (stateRef.current.redact) {
      const r = redact(full, target.cwd);
      full = r.text;
      if (r.count) notice(`${I.shield} ${r.count} dado(s) sensível(is) mascarado(s) antes de enviar · /filtro para desligar`);
    }
    dispatch({ type: "send", tabId: target.id, text, images: images.length ? images.map((i) => i.thumb) : undefined });
    setScroll(0);
    const content: UserContent = images.length
      ? [
          ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mime, data: i.data } })),
          ...(full.trim() ? [{ type: "text" as const, text: full }] : []),
        ]
      : full;
    getSession(target).send(content);
  };

  function flushQueue(tabId: string) {
    const target = findTab(tabId);
    if (!target || target.busy || target.queue.length === 0) return;
    const [next] = target.queue;
    dispatch({ type: "dequeue", tabId });
    send(target, next!.text, next!.images);
  }

  const notice = (text: string, tone: "info" | "error" = "info") =>
    dispatch({ type: "notice", tabId: tab.id, text, tone });

  // ----------------------------------------------------------- actions

  const newConversation = () => {
    if (tab.busy) return notice("espere a resposta terminar (ou esc para cancelar) antes de trocar de conversa");
    stopSession(tab.id);
    dispatch({ type: "new-conversation", tabId: tab.id });
    setSelectedTool(undefined);
    setScroll(0);
    setFocus("input");
  };

  const openConversation = async (index: number) => {
    const item = sidebarItems(tab, search)[index];
    if (!item) return;
    if (item === "new") return newConversation();
    if (item.id === tab.sessionId) return setFocus("input");
    if (tab.busy) return notice("espere a resposta terminar (ou esc para cancelar) antes de trocar de conversa");
    stopSession(tab.id);
    const blocks = await loadConversation(item.file);
    dispatch({ type: "load-conversation", tabId: tab.id, sessionId: item.id, blocks });
    setSelectedTool(undefined);
    setScroll(0);
    setSearch(undefined);
    setFocus("input");
  };

  const setMode = (mode: Tab["mode"]) => {
    if (tab.mode === mode) return;
    if (tab.busy) return notice("espere a resposta terminar antes de trocar o modo");
    stopSession(tab.id);
    dispatch({ type: "set-mode", tabId: tab.id, mode });
  };

  /** Session settings changed: idle sessions restart (resuming) on their next message. */
  const restartIdleSessions = () => {
    for (const x of stateRef.current.tabs) if (!x.busy) stopSession(x.id);
  };

  const setModel = (model: string | undefined) => {
    if (tab.busy) return notice("espere a resposta terminar antes de trocar o modelo");
    dispatch({ type: "set-model", tabId: tab.id, model: undefined });
    dispatch({ type: "set-default-model", model });
    restartIdleSessions();
    notice(model ? `modelo: ${model} (vale a partir da próxima mensagem)` : "modelo padrão do Claude Code restaurado");
  };

  /** The value only goes into the environment of the claude process; the chat gets the variable name. */
  const setSecret = (name: string, value: string) => {
    if (!value) return;
    process.env[name] = value;
    addSecret(name, value);
    restartIdleSessions();
    dispatch({
      type: "add-context",
      tabId: tab.id,
      text: `[O usuário informou um segredo na variável de ambiente $${name}. Use $${name} nos comandos, sem imprimir, ler ou exibir o valor.]`,
    });
    notice(`${I.shield} $${name} disponível para o Claude, sem o valor passar pelo chat`);
  };

  const EFFORTS = ["low", "medium", "high"];
  const setEffort = (effort: string) => {
    if (!EFFORTS.includes(effort)) return notice("use: /esforco low | medium | high", "error");
    dispatch({ type: "set-effort", effort });
    restartIdleSessions();
    notice(`esforço: ${effort}${effort === "low" ? " (econômico)" : ""}`);
  };

  // ------------------------------------------------------------ agents

  const agents = useMemo(() => loadAgents(tab.cwd), [tab.cwd, agentsVersion]);
  const activeAgent: Agent | undefined = state.agent ? agents.find((a) => a.id === state.agent) : undefined;

  const setAgent = (id: string | undefined) => {
    if (tab.busy) return notice("espere a resposta terminar antes de trocar o agente");
    const agent = id ? loadAgents(tab.cwd).find((a) => a.id === id) : undefined;
    if (id && !agent) return notice(`agente "${id}" não encontrado · /agentes lista os disponíveis`, "error");
    dispatch({ type: "set-agent", agent: agent?.id });
    restartIdleSessions();
    notice(agent ? `${I.agent} agente: ${agent.name} (vale a partir da próxima mensagem)` : `${I.agent} agente padrão (conciso) restaurado`);
  };

  const openAgents = () => {
    setAgentsVersion((v) => v + 1);
    const current = activeAgent ? agents.indexOf(activeAgent) + 1 : 0;
    setOverlay({ kind: "agents", index: current });
  };

  /** Opens an agent or ticket note in the editor; esc returns to `back`. */
  const editAgentFile = (path: string, back: "agents" | "tickets" | "flows" = "agents") => {
    let text = "";
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return notice(`não consegui ler ${path}`, "error");
    }
    setOverlay({
      kind: "agent-edit",
      path,
      back,
      ce: { editor: { value: text, cursor: 0 }, lang: "md", label: basename(path), original: text },
    });
  };

  const saveAgentFile = (o: Extract<Overlay, { kind: "agent-edit" }>) => {
    try {
      writeFileSync(o.path, o.ce.editor.value);
    } catch (err) {
      return notice(`não consegui salvar ${o.path}: ${(err as Error).message}`, "error");
    }
    if (o.back === "flows") {
      setFlowsVersion((v) => v + 1);
      // Always-rules and the flow summary live in the system prompt: idle sessions restart.
      restartIdleSessions();
      notice(`${I.save} ${basename(o.path)} salvo · vale a partir da próxima mensagem`);
      return setOverlay({ kind: "flows", index: Math.max(0, loadFlows(tab.cwd).findIndex((f) => f.path === o.path)) });
    }
    if (o.back === "tickets") {
      setTicketsVersion((v) => v + 1);
      notice(`${I.save} ${basename(o.path)} salvo`);
      return openTickets();
    }
    setAgentsVersion((v) => v + 1);
    const saved = loadAgents(tab.cwd);
    const edited = saved.find((a) => a.path === o.path);
    // The running agent changed: idle sessions pick up the new text on their next message.
    if (edited && edited.id === state.agent) restartIdleSessions();
    notice(`${I.save} ${tildePath(o.path)} salvo${edited && edited.id === state.agent ? " · vale a partir da próxima mensagem" : ""}`);
    setOverlay({ kind: "agents", index: Math.max(0, saved.findIndex((a) => a.path === o.path) + 1) });
  };

  // ----------------------------------------------------------- tickets

  const allTickets = useMemo(() => listTickets(), [ticketsVersion]);
  const project = basename(tab.cwd);
  const projectTickets = allTickets.filter((x) => x.project === project);
  const pendingTickets = projectTickets.filter((x) => x.status === "pendente");
  const ticketsShown = (all: boolean) => (all ? projectTickets : pendingTickets);

  const openTickets = (all = false) => setOverlay({ kind: "tickets", index: 0, all });

  const setTicketStatus = (ticket: Ticket, status: TicketStatus, result?: string) => {
    try {
      updateTicket(ticket.id, { status, result });
    } catch (err) {
      return notice(`não consegui atualizar o ticket #${ticket.id}: ${(err as Error).message}`, "error");
    }
    setTicketsVersion((v) => v + 1);
    notice(`${I.ticket} #${ticket.id} ${ticket.title} → ${status}`);
    // Claude learns about it with the next message, so it does not reopen or redo the work.
    dispatch({ type: "add-context", tabId: tab.id, text: `[O usuário marcou o ticket #${ticket.id} "${ticket.title}" como ${status}${result ? `: ${result}` : ""}.]` });
    raiseTrigger(tab.id, `ticket-${status}` as FlowTrigger, ticket);
  };

  /** Finishing or cancelling asks for the one-line solution or reason (optional). */
  const askTicketResult = (ticket: Ticket, status: TicketStatus) =>
    status === "pendente"
      ? (setTicketStatus(ticket, status), openTickets())
      : setOverlay({
          kind: "prompt",
          purpose: "ticket-result",
          ticket: ticket.id,
          status,
          title: `#${ticket.id} ${status === "finalizado" ? "solução" : "motivo do cancelamento"} em uma frase (vazio = sem)`,
          editor: ed.setText(ticket.result),
        });

  // ------------------------------------------------------ orchestration

  const flows = useMemo(() => loadFlows(tab.cwd), [tab.cwd, flowsVersion]);
  /** Flows waiting for the current turn to end before asking. */
  const pendingTriggers = useRef(new Map<string, Omit<FlowBlock, "id">[]>());
  /** A flow step Claude is working on: resolved when the turn ends. */
  const turnWaiters = useRef(new Map<string, (ok: boolean) => void>());
  /** Tabs with a flow running; triggers there are ignored so a flow cannot fire itself. */
  const flowRunning = useRef(new Set<string>());

  /** Queues an "ask" card for every flow on this trigger; shown when the tab is idle. */
  function raiseTrigger(tabId: string, trigger: FlowTrigger, ticket?: { id: number; title: string }) {
    if (flowRunning.current.has(tabId)) return;
    const target = findTab(tabId);
    if (!target) return;
    const matching = loadFlows(target.cwd).filter((f) => f.trigger === trigger && f.steps.length);
    if (!matching.length) return;
    const list = pendingTriggers.current.get(tabId) ?? [];
    for (const f of matching) list.push(flowCard(f, ticket ? `ticket #${ticket.id} ${trigger.slice(7)}` : TRIGGER_LABEL[trigger], ticket));
    pendingTriggers.current.set(tabId, list);
    if (!target.busy) flushTriggers(tabId);
  }

  function flowCard(f: Flow, reason: string, ticket?: { id: number; title: string }): Omit<FlowBlock, "id"> {
    return {
      kind: "flow",
      flowId: f.id,
      name: f.name,
      reason,
      ticket: ticket ? { id: ticket.id, title: ticket.title } : undefined,
      state: "ask",
      steps: f.steps.map((st) => ({ text: st.text, shell: st.shell, status: "pending" })),
    };
  }

  function flushTriggers(tabId: string) {
    const list = pendingTriggers.current.get(tabId);
    if (!list?.length) return;
    pendingTriggers.current.delete(tabId);
    for (const block of list) dispatch({ type: "add-flow", tabId, block });
    const target = findTab(tabId);
    if (target) notify(`Phoenix A · ${target.name}`, `Orquestração aguardando: ${list.map((b) => b.name).join(", ")}`);
  }

  flowRef.current.ticketEvent = (tabId, text) => {
    const m = text.match(/^ticket #(\d+) (aberto|→ (finalizado|cancelado|pendente))/);
    if (!m) return;
    const id = Number(m[1]);
    const status = m[3] ?? "aberto";
    if (status === "pendente") return;
    const ticket = listTickets().find((x) => x.id === id);
    raiseTrigger(tabId, `ticket-${status}` as FlowTrigger, ticket ? { id, title: ticket.title } : { id, title: "" });
  };

  flowRef.current.turnEnd = (tabId, ok) => {
    const waiter = turnWaiters.current.get(tabId);
    if (waiter) {
      turnWaiters.current.delete(tabId);
      setTimeout(() => waiter(ok), 0);
      return;
    }
    setTimeout(() => flushTriggers(tabId), 0);
  };

  const flowBlock = (tabId: string, id: string) =>
    findTab(tabId)?.blocks.find((b): b is FlowBlock => b.kind === "flow" && b.id === id);

  /** Runs the steps from the first one not done: `$` steps here, the rest by Claude. */
  async function runFlow(tabId: string, id: string) {
    const target = findTab(tabId);
    const b = flowBlock(tabId, id);
    if (!target || !b) return;
    if (target.busy) return notice("espere a resposta terminar para rodar a orquestração");
    if (flowRunning.current.has(tabId)) return notice("já há uma orquestração rodando nesta aba");
    flowRunning.current.add(tabId);
    const steps = b.steps.map((st) => (st.status === "ok" ? st : { ...st, status: "pending" as const, output: undefined }));
    const patch = (p: Partial<FlowBlock>) => dispatch({ type: "patch-flow", tabId, id, patch: p });
    const setStep = (i: number, st: Partial<FlowBlock["steps"][number]>) => {
      steps[i] = { ...steps[i]!, ...st };
      patch({ steps: [...steps] });
    };
    patch({ state: "running", steps: [...steps] });
    const tag = `orquestração "${b.name}"${b.ticket ? ` · ticket #${b.ticket.id}${b.ticket.title ? ` ${b.ticket.title}` : ""}` : ""}`;
    try {
      let i = steps.findIndex((st) => st.status !== "ok");
      while (i >= 0 && i < steps.length) {
        const step = steps[i]!;
        if (step.shell) {
          setStep(i, { status: "running" });
          const { output, exitCode } = await runShell(step.text, target.cwd, 10 * 60_000);
          const tail = output.slice(-4000);
          if (exitCode !== 0) {
            setStep(i, { status: "fail", output: tail });
            patch({ state: "failed" });
            // The failure goes to Claude to fix; the user reruns the flow from this step.
            const fresh = findTab(tabId);
            if (fresh) {
              send(
                fresh,
                `[${tag}] o passo \`$ ${step.text}\` falhou (código ${exitCode}). Corrija a causa e não rode os passos seguintes; eu rodo a orquestração de novo depois.\n\`\`\`\n${tail.slice(-3000)}\n\`\`\``,
              );
            }
            return;
          }
          setStep(i, { status: "ok", output: tail });
          i++;
          continue;
        }
        // Consecutive instructions go to Claude together, as one turn.
        let j = i;
        while (j < steps.length && !steps[j]!.shell) j++;
        for (let k = i; k < j; k++) setStep(k, { status: "running" });
        const list = steps.slice(i, j).map((st, k) => `${i + k + 1}. ${st.text}`).join("\n");
        const fresh = findTab(tabId);
        if (!fresh) return;
        const done = new Promise<boolean>((resolve) => turnWaiters.current.set(tabId, resolve));
        send(fresh, `[${tag} · passo${j - i > 1 ? "s" : ""} ${i + 1}${j - i > 1 ? `–${j}` : ""} de ${steps.length}]\n${list}\nFaça só isso e responda em uma linha. Se não for possível, diga por quê.`);
        const ok = await done;
        for (let k = i; k < j; k++) setStep(k, { status: ok ? "ok" : "fail" });
        if (!ok) {
          patch({ state: "failed" });
          return;
        }
        i = j;
      }
      patch({ state: "done" });
      notice(`${I.check} orquestração "${b.name}" concluída`);
    } finally {
      flowRunning.current.delete(tabId);
    }
  }

  const skipFlow = (tabId: string, id: string) => {
    const b = flowBlock(tabId, id);
    if (!b) return;
    dispatch({ type: "patch-flow", tabId, id, patch: { state: "skipped", steps: b.steps.map((st) => (st.status === "ok" ? st : { ...st, status: "skipped" })) } });
  };

  /** /orquestracao <id>, or ⏎ in the list: a manual run starts right away. */
  const runFlowNow = (f: Flow) => {
    if (tab.busy) return notice("espere a resposta terminar para rodar a orquestração");
    if (!f.steps.length) return notice(`"${f.name}" não tem passos${f.trigger === "sempre" ? ": é uma regra que vale sempre, vai no prompt de todo agente" : ""}`);
    dispatch({ type: "add-flow", tabId: tab.id, block: { ...flowCard(f, "manual"), state: "running" } });
    // The block id is assigned by the reducer; run it once it is in the state.
    setTimeout(() => {
      const added = [...(findTab(tab.id)?.blocks ?? [])].reverse().find((b): b is FlowBlock => b.kind === "flow" && b.flowId === f.id);
      if (added) void runFlow(tab.id, added.id);
    }, 0);
  };

  // Re-read the folder: files may have been added or edited outside claude-tui.
  const openFlows = () => {
    setFlowsVersion((v) => v + 1);
    setOverlay({ kind: "flows", index: 0 });
  };

  const cycleTheme = () => {
    const i = themes.findIndex((x) => x.name === state.theme);
    dispatch({ type: "set-theme", name: themes[(i + 1) % themes.length]!.name });
  };

  const switchTab = (index: number) => {
    if (index === state.active || index < 0 || index >= state.tabs.length) return;
    drafts.current.set(tab.id, editor);
    const next = state.tabs[index]!;
    setEditor(drafts.current.get(next.id) ?? ed.emptyEditor);
    dispatch({ type: "set-active", index });
    dispatch({ type: "set-unread", tabId: next.id, unread: false });
    setSelectedTool(undefined);
    setScroll(0);
    setSidebarCursor(0);
    setSearch(undefined);
    setEditingPermission(false);
  };

  const addTab = (raw: string): string | undefined => {
    const dir = resolve(tab.cwd, expandHome(raw.trim() || "."));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return `não é um diretório: ${dir}`;
    const open = state.tabs.findIndex((x) => x.cwd === dir);
    if (open >= 0) {
      switchTab(open);
      return undefined;
    }
    drafts.current.set(tab.id, editor);
    const created = newTab(dir);
    dispatch({ type: "add-tab", tab: created });
    setEditor(ed.emptyEditor);
    setScroll(0);
    refreshTab(created);
    return undefined;
  };

  const closeTab = (target: Tab = tab) => {
    if (state.tabs.length <= 1) return notice("esta é a única aba aberta");
    stopSession(target.id);
    dispatch({ type: "close-tab", tabId: target.id });
    // The input draft belongs to the active tab; keep it when closing another one.
    if (target.id === tab.id) setEditor(ed.emptyEditor);
  };

  const quit = () => {
    logsRef.current?.stop();
    for (const s of sessions.current.values()) s.stop();
    exit();
  };

  const answerPermission = (choice: "allow" | "always" | "deny", updatedInput?: Record<string, unknown>) => {
    const p = tab.permission;
    const s = sessions.current.get(tab.id);
    if (!p || !s) return;
    if (choice === "deny") {
      s.respond(p.requestId, { behavior: "deny", message: "O usuário recusou esta ação." });
      dispatch({ type: "permission-done", tabId: tab.id, allowed: false });
    } else {
      s.respond(p.requestId, { behavior: "allow", updatedInput: updatedInput ?? p.input });
      dispatch({
        type: "permission-done",
        tabId: tab.id,
        allowed: true,
        always: choice === "always" ? p.toolName : undefined,
      });
    }
    setEditingPermission(false);
    setEditor(drafts.current.get(`${tab.id}:before-edit`) ?? ed.emptyEditor);
  };

  const editableField = (input: Record<string, unknown>, tool: string): string => {
    if (tool === "Bash" && typeof input.command === "string") return input.command;
    if (tool === "Edit" && typeof input.new_string === "string") return input.new_string;
    if (tool === "Write" && typeof input.content === "string") return input.content;
    return JSON.stringify(input, null, 2);
  };

  const startEditPermission = () => startCodeEdit("perm");

  const submitEditedPermission = () => {
    const p = tab.permission;
    if (!p) return;
    const v = editor.value;
    let updated: Record<string, unknown>;
    if (p.toolName === "Bash") updated = { ...p.input, command: v };
    else if (p.toolName === "Edit") updated = { ...p.input, new_string: v };
    else if (p.toolName === "Write") updated = { ...p.input, content: v };
    else {
      try {
        updated = JSON.parse(v);
      } catch {
        return notice("JSON inválido: corrija ou tecle esc para voltar", "error");
      }
    }
    answerPermission("allow", updated);
  };

  // ------------------------------------------------- inline code editing

  const codeEdit = codeEditState?.tabId === tab.id ? codeEditState.ce : undefined;
  const setCe = (f: (ce: CodeEdit) => CodeEdit) =>
    setCodeEditState((s) => (s ? { ...s, ce: f(s.ce) } : s));
  const shortFile = (p: unknown) => {
    if (typeof p !== "string") return "";
    const rel = relative(tab.cwd, p);
    return rel.startsWith("..") ? p : rel;
  };

  /** Opens the code editor inside the bubble: "perm", "tool:<id>" or "block:<blockId>:<n>". */
  function startCodeEdit(what: string) {
    let ce: CodeEdit | undefined;
    if (what === "perm") {
      const p = tab.permission;
      if (!p) return;
      const file = typeof p.input.file_path === "string" ? p.input.file_path : "";
      const text = editableField(p.input, p.toolName);
      ce = {
        target: { kind: "perm", toolId: p.toolUseId },
        editor: { value: text, cursor: 0 },
        lang: p.toolName === "Bash" ? "sh" : file ? langOf(file) : "json",
        label: file ? shortFile(file) : p.toolName === "Bash" ? "comando" : p.toolName,
        original: text,
      };
      drafts.current.set(`${tab.id}:before-edit`, editor);
    } else if (what.startsWith("tool:")) {
      const b = tab.blocks.find((x): x is ToolBlock => x.kind === "tool" && x.id === what.slice(5));
      if (!b) return;
      const text = editableField(b.input, b.name);
      ce = {
        target: { kind: "applied", toolId: b.id },
        editor: { value: text, cursor: 0 },
        lang: langOf(String(b.input.file_path ?? "")),
        label: shortFile(b.input.file_path),
        original: text,
      };
    } else if (what.startsWith("block:")) {
      const rest = what.slice(6);
      const blockId = rest.slice(0, rest.lastIndexOf(":"));
      const n = rest.slice(rest.lastIndexOf(":") + 1);
      const b = tab.blocks.find((x) => x.kind === "text" && x.id === blockId);
      const found = b && b.kind === "text" ? codeBlockAt(b.text, Number(n)) : undefined;
      if (!found) return;
      ce = {
        target: { kind: "block", blockId, n: Number(n) },
        editor: { value: found.code, cursor: 0 },
        lang: found.lang,
        label: `bloco ${found.lang || "de código"}`,
        original: found.code,
      };
    }
    if (ce) setCodeEditState({ tabId: tab.id, ce });
  }

  function cancelCodeEdit() {
    setCodeEditState(undefined);
  }

  function patchedDiff(d: DiffInfo | undefined, text: string): DiffInfo | undefined {
    if (!d) return d;
    const lines = text.split("\n");
    return { ...d, added: lines.slice(0, 30), hidden: Math.max(0, lines.length - 30) };
  }

  function saveCodeEdit() {
    const ce = codeEdit;
    if (!ce) return;
    const v = ce.editor.value;
    const changed = v !== ce.original;
    const fence = (code: string) => `\`\`\`${ce.lang}\n${code}\n\`\`\``;

    if (ce.target.kind === "perm") {
      const p = tab.permission;
      if (!p) return cancelCodeEdit();
      let updated: Record<string, unknown>;
      if (p.toolName === "Bash") updated = { ...p.input, command: v };
      else if (p.toolName === "Edit") updated = { ...p.input, new_string: v };
      else if (p.toolName === "Write") updated = { ...p.input, content: v };
      else {
        try {
          updated = JSON.parse(v);
        } catch {
          return notice("JSON inválido: corrija ou tecle esc para voltar", "error");
        }
      }
      if (changed) {
        const diff = computeDiff(tab.cwd, p.toolName, updated);
        dispatch({ type: "patch-tool", tabId: tab.id, toolId: p.toolUseId, patch: { input: updated, ...(diff ? { diff } : {}) } });
        dispatch({
          type: "add-context",
          tabId: tab.id,
          text: `[O usuário ajustou manualmente sua ação ${p.toolName}${ce.label ? ` em ${ce.label}` : ""} antes de permitir. Versão aplicada:\n${fence(v)}]`,
        });
      }
      setCodeEditState(undefined);
      return answerPermission("allow", updated);
    }

    if (!changed) return cancelCodeEdit();

    if (ce.target.kind === "applied") {
      const id = ce.target.toolId;
      const b = tab.blocks.find((x): x is ToolBlock => x.kind === "tool" && x.id === id);
      const path = b ? editedPath(tab.cwd, b.name, b.input) : undefined;
      if (!b || !path) return cancelCodeEdit();
      const current = readOrNull(path);
      const after = ce.original;
      let next: string;
      if (current === null) return notice(`${ce.label} não existe mais`, "error");
      if (b.name === "Write") {
        if (current !== after) return notice(`${ce.label} mudou depois desta edição: não salvei para não perder nada`, "error");
        next = v;
      } else {
        const count = after ? current.split(after).length - 1 : 0;
        if (count !== 1)
          return notice(`não achei o trecho desta edição em ${ce.label} (o arquivo mudou depois): não salvei`, "error");
        next = current.replace(after, () => v);
      }
      try {
        writeFileSync(path, next);
      } catch (err) {
        return notice(`não consegui salvar ${ce.label}: ${(err as Error).message}`, "error");
      }
      const input = b.name === "Write" ? { ...b.input, content: v } : { ...b.input, new_string: v };
      dispatch({
        type: "patch-tool",
        tabId: tab.id,
        toolId: id,
        patch: { input, diff: patchedDiff(b.diff, v), ...(b.snapshot ? { snapshot: { ...b.snapshot, after: next } } : {}) },
      });
      dispatch({
        type: "add-context",
        tabId: tab.id,
        text: `[O usuário editou manualmente ${ce.label} depois da sua alteração. O trecho agora é:\n${fence(v)}]`,
      });
      notice(`${I.edit} salvo em ${ce.label}`);
      return setCodeEditState(undefined);
    }

    const { blockId, n } = ce.target;
    const b = tab.blocks.find((x) => x.kind === "text" && x.id === blockId);
    if (!b || b.kind !== "text") return cancelCodeEdit();
    dispatch({ type: "edit-text-block", tabId: tab.id, blockId, n, text: replaceCodeBlock(b.text, n, v) });
    dispatch({
      type: "add-context",
      tabId: tab.id,
      text: `[O usuário ajustou manualmente um bloco de código da sua resposta. Versão dele:\n${fence(v)}]`,
    });
    setCodeEditState(undefined);
  }

  /** Keys while the inline editor is open; returns true when it took the key. */
  function codeEditKeys(input: string, key: Parameters<Parameters<typeof useInput>[0]>[1]): boolean {
    if (!codeEdit) return false;
    if (key.escape) return cancelCodeEdit(), true;
    if (key.ctrl && input === "s") return saveCodeEdit(), true;
    if (key.ctrl && input === "v") {
      void clipboardText().then((txt) => txt && setCe((c) => ({ ...c, editor: ed.insert(c.editor, txt.replace(/\r\n?/g, "\n")) })));
      return true;
    }
    if (key.pageUp || key.pageDown || (key.ctrl && input === "q")) return false;
    const next = codeKey(codeEdit.editor, input, key);
    if (next) setCe((c) => ({ ...c, editor: next }));
    return true;
  }

  /** Puts the cursor at line/column (from a click). */
  function placeCodeCursor(line: number, col: number | "end") {
    const place = <C extends { editor: ed.Editor }>(c: C): C => {
      const lines = c.editor.value.split("\n");
      const l = Math.max(0, Math.min(lines.length - 1, line));
      const len = lines[l]!.length;
      const start = lines.slice(0, l).reduce((n, s) => n + s.length + 1, 0);
      return { ...c, editor: { ...c.editor, cursor: start + (col === "end" ? len : Math.max(0, Math.min(len, col))) } };
    };
    if (overlay?.kind === "agent-edit") return setOverlay({ ...overlay, ce: place(overlay.ce) });
    setCe(place);
  }

  // ------------------------------------------------------------- logs

  /** `/logs <container>` follows a docker container; anything else runs as a shell command. */
  async function openLogs(spec: string) {
    const list = await dockerContainers();
    setContainers(list);
    let target = spec.trim();
    if (!target) {
      if (logsRef.current) return setFocus("logs");
      if (list.length === 1) target = list[0]!;
      else
        return notice(
          list.length
            ? `qual container? ${list.join(", ")} · use /logs <nome> (ou /logs <comando>, ex.: /logs tail -f app.log)`
            : "nenhum container rodando · use /logs <comando>, ex.: /logs tail -f app.log",
        );
    }
    logsRef.current?.stop();
    const stream = new LogStream(target, list.includes(target), tab.cwd, () => setLogsTick((n) => n + 1));
    logsRef.current = stream;
    stream.start();
    setLogsView({ errorsOnly: false, scroll: 0, focused: true, selected: undefined });
    setFocus("logs");
  }

  function closeLogs() {
    logsRef.current?.stop();
    logsRef.current = undefined;
    if (focus === "logs") setFocus("input");
    setLogsTick((n) => n + 1);
  }

  /** Sends the selected (or the last) error with its stack trace to Claude. */
  function investigate() {
    const stream = logsRef.current;
    if (!stream) return;
    const index = logsView.selected ?? stream.lastError();
    if (index === undefined) return notice("nenhum erro no log ainda: clique numa linha para escolher o que investigar");
    const excerpt = stream.excerpt(index);
    const files = [...new Set(findRefs(excerpt, tab.cwd).map((r) => `${shortPath(r.path, tab.cwd)}:${r.line}`))];
    const text = [
      `Investigue este erro do log de \`${stream.spec}\`: ache a causa raiz no código (não só o sintoma) e proponha a correção.`,
      "```",
      excerpt,
      "```",
      ...(files.length ? [`Arquivos citados no stack: ${files.join(", ")}`] : []),
    ].join("\n");
    setFocus("input");
    if (tab.busy) {
      dispatch({ type: "queue", tabId: tab.id, item: { text } });
      return notice("investigação entrou na fila");
    }
    send(tab, text);
  }

  function logsKeys(input: string, key: Parameters<Parameters<typeof useInput>[0]>[1]) {
    const stream = logsRef.current;
    if (!stream) return setFocus("input");
    const shown = shownLines(stream, logsView.errorsOnly);
    const pos = logsView.selected !== undefined ? shown.indexOf(logsView.selected) : -1;
    const select = (p: number) => {
      const i = shown[Math.max(0, Math.min(shown.length - 1, p))];
      if (i === undefined) return;
      const fromEnd = shown.length - 1 - shown.indexOf(i);
      const room = logsH - 2;
      setLogsView((v) => ({
        ...v,
        selected: i,
        scroll: fromEnd < v.scroll ? fromEnd : fromEnd > v.scroll + room ? fromEnd - room : v.scroll,
      }));
    };
    if (key.escape) return setFocus("input");
    if (key.upArrow || input === "k") return select(pos < 0 ? shown.length - 1 : pos - 1);
    if (key.downArrow || input === "j") return select(pos < 0 ? shown.length - 1 : pos + 1);
    if (key.return || input === "i") return investigate();
    if (input === "e") return setLogsView((v) => ({ ...v, errorsOnly: !v.errorsOnly, scroll: 0 }));
    if (input === "c") return stream.clear();
    if (input === "x") return closeLogs();
    if (input === "G" || key.end) return setLogsView((v) => ({ ...v, scroll: 0, selected: undefined }));
  }

  /** Puts `@file:line` in the input, so the file goes with the next message. */
  function mentionSource(path: string, line: number) {
    setOverlay(null);
    setFocus("input");
    setEditor((e) => ed.insert(e, `${e.value && !/\s$/.test(e.value) ? " " : ""}@${shortPath(path, tab.cwd)}:${line} `));
  }

  /** Moves a saved conversation (and its side folder) to the trash. */
  function deleteConversation(index: number) {
    setConfirmDelete(undefined);
    const item = sidebarItems(tab, search)[index];
    if (!item || item === "new") return;
    const targets = [item.file, item.file.replace(/\.jsonl$/, "")].filter((p) => existsSync(p));
    const proc = spawn("gio", ["trash", ...targets], { stdio: "ignore" });
    const target = tab;
    proc.on("error", () => notice("não consegui excluir: o comando gio não está disponível", "error"));
    proc.on("close", (code) => {
      if (code !== 0) return notice(`não consegui mover "${item.title}" para a lixeira`, "error");
      if (target.sessionId === item.id) newConversation();
      setSidebarCursor((c) => Math.max(0, Math.min(c, sidebarItems(target, search).length - 2)));
      notice(`${I.trash} "${item.title}" foi para a lixeira`);
      refreshTab(target);
    });
  }

  /** Moves every conversation of the project to the trash, except the one open now. */
  function clearConversations() {
    setConfirmClear(false);
    const target = tab;
    const items = target.conversations.filter((c) => c.id !== target.sessionId);
    if (!items.length) return notice("não há conversas para limpar");
    const targets = items.flatMap((c) => [c.file, c.file.replace(/\.jsonl$/, "")]).filter((p) => existsSync(p));
    const proc = spawn("gio", ["trash", ...targets], { stdio: "ignore" });
    proc.on("error", () => notice("não consegui limpar: o comando gio não está disponível", "error"));
    proc.on("close", (code) => {
      if (code !== 0) notice("algumas conversas não foram para a lixeira", "error");
      else notice(`${I.broom} ${items.length} conversa${items.length === 1 ? "" : "s"} foram para a lixeira`);
      setSidebarCursor(0);
      refreshTab(target);
    });
  }

  const runCommand = (name: string, arg: string): boolean => {
    switch (name) {
      case "nova":
      case "new":
      case "clear":
        newConversation();
        return true;
      case "chat":
        setMode("chat");
        return true;
      case "agente":
      case "agent":
        setMode("agent");
        return true;
      case "agentes":
      case "agents":
      case "perfil":
        if (arg) setAgent(arg === "padrao" || arg === "padrão" || arg === "default" ? undefined : arg);
        else openAgents();
        return true;
      case "orquestracao":
      case "orquestração":
      case "orq": {
        if (!arg) {
          openFlows();
          return true;
        }
        const f = loadFlows(tab.cwd).find((x) => x.id === arg || x.name.toLowerCase() === arg.toLowerCase());
        if (f) runFlowNow(f);
        else notice(`orquestração "${arg}" não encontrada · /orquestracao lista as disponíveis`, "error");
        return true;
      }
      case "tickets":
      case "ticket":
        if (arg === "on" || arg === "off") {
          dispatch({ type: "set-tickets", on: arg === "on" });
          restartIdleSessions();
          notice(arg === "on" ? `${I.ticket} tickets ligados: o Claude registra as demandas em ${tildePath(ticketsDir())}` : "tickets desligados: o Claude não registra demandas");
        } else openTickets(arg === "todos" || arg === "all");
        return true;
      case "modelo":
      case "model":
        if (arg) setModel(arg);
        else setOverlay({ kind: "prompt", purpose: "model", title: "Modelo (ex.: opus, sonnet, haiku, grok, copilot; vazio = padrão)", editor: ed.emptyEditor });
        return true;
      case "segredo":
      case "secret":
        if (tab.busy) notice("espere a resposta terminar antes de informar o segredo");
        else if (!/^[A-Za-z_]\w*$/.test(arg)) notice("uso: /segredo NOME (letras, números e _)", "error");
        else setOverlay({ kind: "prompt", purpose: "secret", name: arg, title: `Valor de $${arg} (não passa pelo chat)`, editor: ed.emptyEditor });
        return true;
      case "tema":
        cycleTheme();
        return true;
      case "esforco":
      case "esforço":
      case "effort":
        if (arg) setEffort(arg);
        else setEffort(EFFORTS[(EFFORTS.indexOf(state.effort) + 1) % EFFORTS.length]!);
        return true;
      case "detalhes":
        dispatch({ type: "toggle-details" });
        return true;
      case "aba":
        if (arg) {
          const err = addTab(arg);
          if (err) notice(err, "error");
        } else openNewTabPrompt();
        return true;
      case "fechar":
        closeTab();
        return true;
      case "logs":
      case "log":
        void openLogs(arg);
        return true;
      case "filtro":
      case "filter": {
        const on = arg === "on" || arg === "ligar" ? true : arg === "off" || arg === "desligar" ? false : !state.redact;
        dispatch({ type: "set-redact", on });
        notice(
          on
            ? `${I.shield} filtro ligado: segredos, valores do .env e dados pessoais são mascarados; o Claude não lê .env`
            : "filtro desligado: o texto vai como está (cuidado com logs de produção)",
          on ? "info" : "error",
        );
        restartIdleSessions();
        return true;
      }
      case "painel":
        dispatch({ type: "toggle-sidebar" });
        return true;
      case "ajuda":
      case "help":
        setOverlay({ kind: "help" });
        return true;
      case "sair":
      case "exit":
      case "quit":
        quit();
        return true;
    }
    return false;
  };

  const openNewTabPrompt = () =>
    setOverlay({ kind: "prompt", purpose: "new-tab", title: "Diretório da nova aba", editor: ed.setText(tab.cwd + "/") });

  const submit = (current: ed.Editor = editor) => {
    if (editingPermission) return submitEditedPermission();
    const text = current.value;
    const images = attachments[tab.id] ?? [];
    if (!text.trim() && images.length === 0) return;
    history.current = [text, ...history.current.filter((h) => h !== text)].slice(0, 100);
    historyPos.current = -1;
    setEditor(ed.emptyEditor);
    setDismissed(undefined);

    if (text.startsWith("!")) {
      const command = text.slice(1).trim();
      if (!command) return;
      const tabId = tab.id;
      runShell(command, tab.cwd).then(({ output, exitCode }) =>
        dispatch({ type: "shell", tabId, command, output, exitCode }),
      );
      setScroll(0);
      return;
    }
    if (text.startsWith("/")) {
      const [, name = "", arg = ""] = text.match(/^\/(\S+)\s*([\s\S]*)$/) ?? [];
      if (runCommand(name, arg.trim())) return;
    }
    setAttachments((a) => ({ ...a, [tab.id]: [] }));
    if (tab.busy) {
      dispatch({ type: "queue", tabId: tab.id, item: { text, images } });
      return;
    }
    send(tab, text, images);
  };

  /** ctrl+v: an image in the clipboard becomes an attachment; text is pasted as usual. */
  const pasteFromClipboard = async () => {
    const tabId = tab.id;
    const image = await clipboardImage();
    if (image) {
      setAttachments((a) => ({ ...a, [tabId]: [...(a[tabId] ?? []), image] }));
      setFocus("input");
      return;
    }
    const text = (await clipboardText()).replace(/\r\n?/g, "\n");
    if (text) setEditor((e) => ed.insert(e, text));
  };

  // ----------------------------------------------------------- palette

  const paletteActions: { label: string; detail?: string; run: () => void }[] = [
    { label: "Nova conversa", detail: "^n", run: newConversation },
    ...containers.map((c) => ({ label: `Logs do container ${c}`, detail: "/logs", run: () => void openLogs(c) })),
    ...(logsRef.current ? [{ label: "Fechar painel de logs", detail: "x", run: closeLogs }] : []),
    {
      label: state.redact ? "Desligar filtro de dados sensíveis" : "Ligar filtro de dados sensíveis",
      detail: "/filtro",
      run: () => void runCommand("filtro", ""),
    },
    { label: "Nova aba (outro diretório)…", detail: "/aba", run: openNewTabPrompt },
    { label: "Fechar aba", detail: "/fechar", run: () => closeTab() },
    { label: `Modo ${tab.mode === "agent" ? "CHAT (sem ferramentas)" : "AGENTE"}`, detail: "⇧tab", run: () => setMode(tab.mode === "agent" ? "chat" : "agent") },
    { label: `Orquestração (${flows.length})`, detail: "/orquestracao", run: openFlows },
    { label: `Tickets de demanda (${pendingTickets.length} pendentes)`, detail: "/tickets", run: () => openTickets() },
    { label: `Trocar agente… (atual: ${activeAgent?.name ?? "padrão"})`, detail: "^g", run: openAgents },
    { label: `Trocar modelo… (atual: ${state.defaultModel ?? "padrão"})`, detail: "/modelo", run: () => runCommand("modelo", "") },
    { label: `Esforço: ${state.effort} → ${EFFORTS[(EFFORTS.indexOf(state.effort) + 1) % EFFORTS.length]}`, detail: "/esforco", run: () => runCommand("esforco", "") },
    { label: state.details ? "Recolher etapas de processamento" : "Mostrar etapas de processamento", detail: "/detalhes", run: () => dispatch({ type: "toggle-details" }) },
    { label: `Trocar tema (atual: ${state.theme})`, detail: "^t", run: cycleTheme },
    { label: state.sidebar ? "Ocultar painel" : "Mostrar painel", detail: "^b", run: () => dispatch({ type: "toggle-sidebar" }) },
    ...state.tabs.map((x, i) => ({ label: `Ir para aba ${i + 1}: ${x.name}`, detail: `alt+${i + 1}`, run: () => switchTab(i) })),
    { label: "Ajuda", detail: "F1", run: () => setOverlay({ kind: "help" }) },
    { label: "Sair", detail: "^q", run: quit },
  ];
  const paletteFiltered =
    overlay?.kind === "palette"
      ? paletteActions.filter((a) => a.label.toLowerCase().includes(overlay.query.toLowerCase()))
      : [];

  // ----------------------------------------------------------- suggestions

  const suggestions: ListItem[] = useMemo(() => {
    if (!token || focus !== "input" || editingPermission || overlay) return [];
    if (dismissed === `${token.kind}${token.start}`) return [];
    const q = token.query.toLowerCase();
    if (token.kind === "/") {
      const names = new Set([...Object.keys(CLAUDE_COMMANDS), ...state.commands, ...tab.slashCommands]);
      const remote = [...names]
        .filter((c) => !LOCAL_COMMANDS.some((l) => l.name === c))
        .map((c) => ({ name: c, description: CLAUDE_COMMANDS[c] ?? "skill / comando do Claude Code" }));
      return [...LOCAL_COMMANDS, ...remote]
        .filter((c) => c.name.toLowerCase().includes(q))
        .sort((a, b) => Number(!a.name.startsWith(q)) - Number(!b.name.startsWith(q)))
        .slice(0, 8)
        .map((c) => ({ label: `/${c.name}`, detail: c.description }));
    }
    const ranked = files
      .filter((f) => f.toLowerCase().includes(q))
      .sort((a, b) => {
        const an = a.slice(a.lastIndexOf("/") + 1).toLowerCase().startsWith(q);
        const bn = b.slice(b.lastIndexOf("/") + 1).toLowerCase().startsWith(q);
        return Number(bn) - Number(an) || a.length - b.length;
      });
    return ranked.slice(0, 6).map((f) => ({ label: `@${f}` }));
  }, [token?.kind, token?.query, token?.start, files, focus, editingPermission, overlay, dismissed, tab.slashCommands, state.commands]);

  const suggestionOpen = suggestions.length > 0;
  const suggestSel = Math.min(suggestIndex, Math.max(0, suggestions.length - 1));

  const acceptSuggestion = (): boolean => {
    const item = suggestions[suggestSel];
    if (!item || !token) return false;
    const current = editor.value.slice(token.start, editor.cursor);
    if (current === item.label) return false;
    setEditor(ed.replaceToken(editor, token.start, item.label + " "));
    setSuggestIndex(0);
    return true;
  };

  // ----------------------------------------------------------- layout

  const cols = Math.max(40, columns);
  const height = Math.max(12, termRows);
  const middleH = height - 3;
  const sidebarW = !state.sidebar || cols < 80 ? 0 : state.sidebarMini ? MINI_WIDTH : Math.min(34, Math.max(26, Math.floor(cols * 0.2)));
  const chatOuterW = cols - sidebarW - (sidebarW ? 1 : 0);
  const chatW = chatOuterW - 4;

  const inputHint: Seg[] = editingPermission
    ? hint(t, [["⏎", "confirma e permite"], ["esc", "volta"], ["⇧⏎", "nova linha"]])
    : hint(t, [["@", "arquivo"], ["/", "comando"], ["!", "shell"], ["⇧⏎", "nova linha"], ["esc", "cancelar"]]);
  const inputBox = inputRows(
    {
      editor,
      focused: focus === "input" && !overlay && (!tab.permission || editingPermission),
      title: editingPermission ? `editando ${tab.permission?.toolName ?? ""} antes de permitir` : undefined,
      placeholder: codeEdit
        ? "editando código no balão acima · ctrl+s salva · esc cancela"
        : tab.permission && !editingPermission ? "responda o pedido acima: s / S / n / e" : tab.busy ? "pode escrever: a mensagem entra na fila" : `pergunte algo ao ${acpActive?.label ?? "Claude"}…`,
      hint: inputHint,
      maxLines: editingPermission ? 10 : 6,
    },
    chatOuterW - 2,
    t,
  );
  const suggestRows: Row[] = suggestionOpen
    ? listRows(suggestions, suggestSel, chatOuterW - 4, t, 8, "suggest").map((r) => ({ ...r, bg: r.bg ?? t.panel }))
    : [];
  const pending = attachments[tab.id] ?? [];
  const attachRows: Row[] = pending.length
    ? [
        {
          segs: [
            { text: "  " },
            ...pending.flatMap((img, i): Seg[] => [
              { text: ` ${I.image} `, fg: t.accent, bg: t.toolBg },
              { text: `imagem ${i + 1} · ${img.width}×${img.height} · ${humanBytes(img.bytes)} `, fg: t.text, bg: t.toolBg },
              { text: `${I.close} `, fg: t.red, bg: t.toolBg, action: `rmimg:${i}` },
              { text: "  " },
            ]),
            { text: "⌫ remove a última", fg: t.dim },
          ],
          bg: t.bg,
        },
      ]
    : [];
  const logsH = logsRef.current ? Math.max(6, Math.min(18, Math.floor(middleH * 0.38))) : 0;
  const chatH = Math.max(3, middleH - inputBox.length - suggestRows.length - attachRows.length - logsH - 1);

  const layout = useMemo(
    () => buildChat(tab, chatW, t, {
        selected: focus === "chat" ? selectedTool : undefined,
        frame: frames[frame % frames.length]!,
        tick: frame,
        agent: acpActive?.agent,
        copied,
        details: state.details,
        expanded: expandedGroups,
        codeEdit,
      }),
    [tab, chatW, t, focus, selectedTool, frame, copied, state.details, expandedGroups, codeEdit, acpActive],
  );
  const toolIds = [...layout.toolRows.keys()];
  const maxScroll = Math.max(0, layout.rows.length - chatH);
  const clampedScroll = Math.min(scroll, maxScroll);

  const ensureVisible = (toolId: string) => {
    const row = layout.toolRows.get(toolId);
    if (row === undefined) return;
    const total = layout.rows.length;
    const top = Math.max(0, total - chatH - clampedScroll);
    if (row < top) setScroll(Math.min(maxScroll, total - chatH - row));
    else if (row >= top + chatH) setScroll(Math.max(0, total - row - 1));
  };

  useEffect(() => {
    const row = layout.cursorRow;
    if (row === undefined) return;
    const total = layout.rows.length;
    const top = Math.max(0, total - chatH - clampedScroll);
    if (row < top + 1) setScroll(Math.min(maxScroll, total - chatH - row + 1));
    else if (row >= top + chatH - 1) setScroll(Math.max(0, total - row - 2));
  }, [layout.cursorRow, codeEdit?.target]);

  // ----------------------------------------------------------- input

  usePaste((text) => {
    const clean = text.replace(/\r\n?/g, "\n");
    if (codeEdit) return setCe((c) => ({ ...c, editor: ed.insert(c.editor, clean) }));
    if (overlay?.kind === "agent-edit") {
      setOverlay({ ...overlay, ce: { ...overlay.ce, editor: ed.insert(overlay.ce.editor, clean) } });
    } else if (overlay?.kind === "prompt") {
      setOverlay({ ...overlay, editor: ed.insert(overlay.editor, clean.replace(/\n/g, "")) });
    } else if (overlay?.kind === "palette") {
      setOverlay({ ...overlay, query: overlay.query + clean.replace(/\n/g, " "), index: 0 });
    } else if (!tab.permission || editingPermission) {
      setFocus("input");
      setEditor((e) => ed.insert(e, clean));
    }
  });

  useInput((input, key) => {
    if (process.env.CTUI_DEBUG) appendFileSync(process.env.CTUI_DEBUG, JSON.stringify({ input, key }) + "\n");
    // Keys typed in a fast burst can arrive as one chunk ("\t\t", "texto\r").
    if (!key.ctrl && !key.meta && input.length > 1 && /[\t\r]/.test(input)) {
      const text = input.replace(/[\t\r\n]/g, "");
      if (!text) {
        const tabs = (input.match(/\t/g) ?? []).length;
        for (let i = 0; i < tabs; i++) cycleFocus(i);
        return;
      }
      if (overlay || (tab.permission && !editingPermission)) return;
      const next = ed.insert(editor, text);
      setFocus("input");
      if (/\r/.test(input)) return submit(next);
      return setEditor(next);
    }
    // ---- always available
    if (key.ctrl && input === "q") return quit();
    if (key.ctrl && input === "c") {
      if (tab.busy) return sessions.current.get(tab.id)?.interrupt();
      if (editor.value) return setEditor(ed.emptyEditor);
      return quit();
    }

    // ---- overlays
    if (overlay) {
      if (overlay.kind === "agent-edit") {
        if (key.escape) return overlay.back === "tickets" ? openTickets() : overlay.back === "flows" ? openFlows() : openAgents();
        if (key.ctrl && input === "s") return saveAgentFile(overlay);
        if (key.ctrl && input === "v") {
          void clipboardText().then((txt) => {
            if (txt) setOverlay((o) => (o?.kind === "agent-edit" ? { ...o, ce: { ...o.ce, editor: ed.insert(o.ce.editor, txt.replace(/\r\n?/g, "\n")) } } : o));
          });
          return;
        }
        const next = codeKey(overlay.ce.editor, input, key);
        if (next) setOverlay({ ...overlay, ce: { ...overlay.ce, editor: next } });
        return;
      }
      if (key.escape) return setOverlay(null);
      if (overlay.kind === "help") return setOverlay(null);
      if (overlay.kind === "flows") {
        if (key.upArrow || input === "k") return setOverlay({ ...overlay, index: Math.max(0, overlay.index - 1) });
        if (key.downArrow || input === "j") return setOverlay({ ...overlay, index: Math.min(flows.length - 1, overlay.index + 1) });
        if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-flow", title: "Nome da orquestração (ex.: Entrega)", editor: ed.emptyEditor });
        const f = flows[overlay.index];
        if (!f) return;
        if (input === "e") return editAgentFile(f.path, "flows");
        if (key.return) {
          setOverlay(null);
          return runFlowNow(f);
        }
        return;
      }
      if (overlay.kind === "tickets") {
        const list = ticketsShown(overlay.all);
        const sel = list[overlay.index];
        if (key.upArrow || input === "k") return setOverlay({ ...overlay, index: Math.max(0, overlay.index - 1) });
        if (key.downArrow || input === "j") return setOverlay({ ...overlay, index: Math.min(list.length - 1, overlay.index + 1) });
        if (key.tab || input === "t") return setOverlay({ ...overlay, all: !overlay.all, index: 0 });
        if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-ticket", title: "Título da demanda", editor: ed.emptyEditor });
        if (!sel) return;
        if (key.return || input === "e") return editAgentFile(sel.path, "tickets");
        if (input === "f") return askTicketResult(sel, "finalizado");
        if (input === "c") return askTicketResult(sel, "cancelado");
        if (input === "p") return askTicketResult(sel, "pendente");
        return;
      }
      if (overlay.kind === "agents") {
        const count = agents.length + 1;
        if (key.upArrow || input === "k") return setOverlay({ ...overlay, index: Math.max(0, overlay.index - 1) });
        if (key.downArrow || input === "j") return setOverlay({ ...overlay, index: Math.min(count - 1, overlay.index + 1) });
        if (key.return) {
          setOverlay(null);
          return setAgent(overlay.index ? agents[overlay.index - 1]?.id : undefined);
        }
        if (input === "e") {
          const a = agents[overlay.index - 1];
          return a ? editAgentFile(a.path) : notice("o agente padrão não tem arquivo; crie um com n");
        }
        if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-agent", title: "Nome do novo agente (ex.: Revisor)", editor: ed.emptyEditor });
        if (key.ctrl && input === "g") return setOverlay(null);
        return;
      }
      if (overlay.kind === "source") {
        if (input === "@" || key.return) return mentionSource(overlay.path, overlay.line);
        return;
      }
      if (overlay.kind === "palette") {
        if (key.upArrow) return setOverlay({ ...overlay, index: Math.max(0, overlay.index - 1) });
        if (key.downArrow) return setOverlay({ ...overlay, index: Math.min(paletteFiltered.length - 1, overlay.index + 1) });
        if (key.return) {
          const action = paletteFiltered[overlay.index];
          setOverlay(null);
          action?.run();
          return;
        }
        if (key.backspace || key.delete) return setOverlay({ ...overlay, query: overlay.query.slice(0, -1), index: 0 });
        if (key.ctrl && input === "k") return setOverlay(null);
        if (input && !key.ctrl && !key.meta) setOverlay({ ...overlay, query: overlay.query + input, index: 0 });
        return;
      }
      // prompt
      const e = overlay.editor;
      if (key.return) {
        if (overlay.purpose === "new-tab") {
          const err = addTab(e.value);
          if (err) return setOverlay({ ...overlay, error: err });
        } else if (overlay.purpose === "secret") {
          setSecret(overlay.name!, e.value);
        } else if (overlay.purpose === "new-flow") {
          const name = e.value.trim();
          const id = agentId(name);
          if (!id) return setOverlay({ ...overlay, error: "use letras ou números no nome" });
          const path = createFlow(id, name);
          setFlowsVersion((v) => v + 1);
          return editAgentFile(path, "flows");
        } else if (overlay.purpose === "new-ticket") {
          const title = e.value.trim();
          if (!title) return setOverlay({ ...overlay, error: "dê um título à demanda" });
          const created = openTicket(title, "", project);
          setTicketsVersion((v) => v + 1);
          notice(`${I.ticket} ticket #${created.id} aberto: ${created.title}`);
          return openTickets();
        } else if (overlay.purpose === "ticket-result") {
          const target = allTickets.find((x) => x.id === overlay.ticket);
          if (target) setTicketStatus(target, overlay.status!, e.value.trim() || undefined);
          return openTickets();
        } else if (overlay.purpose === "new-agent") {
          const name = e.value.trim();
          if (!agentId(name)) return setOverlay({ ...overlay, error: "use letras ou números no nome" });
          const path = createAgent(name);
          setAgentsVersion((v) => v + 1);
          return editAgentFile(path);
        } else {
          setModel(e.value.trim() || undefined);
        }
        return setOverlay(null);
      }
      const next = editKey(e, input, key, false);
      if (next) setOverlay({ ...overlay, editor: next, error: undefined });
      return;
    }

    // ---- the inline code editor owns the keyboard while it is open
    if (codeEdit && codeEditKeys(input, key)) return;

    // ---- global shortcuts
    if (key.ctrl && input === "k") return setOverlay({ kind: "palette", query: "", index: 0 });
    if (key.ctrl && input === "g") return openAgents();
    if (key.ctrl && input === "b") return dispatch({ type: "toggle-sidebar" });
    if (key.ctrl && input === "l") return logsRef.current ? setFocus(focus === "logs" ? "input" : "logs") : void openLogs("");
    if (key.ctrl && input === "t") return cycleTheme();
    if (key.ctrl && input === "n") return newConversation();
    if (key.ctrl && input === "v" && (!tab.permission || editingPermission)) return void pasteFromClipboard();
    if (key.meta && /^[1-9]$/.test(input)) return switchTab(Number(input) - 1);
    if (key.tab && key.shift) return setMode(tab.mode === "agent" ? "chat" : "agent");
    if (key.pageUp) return setScroll(Math.min(maxScroll, clampedScroll + Math.max(1, chatH - 3)));
    if (key.pageDown) return setScroll(Math.max(0, clampedScroll - Math.max(1, chatH - 3)));

    // ---- permission prompt owns the keyboard while it is open
    if (tab.permission && !editingPermission) {
      if (input === "s" || input === "y") return answerPermission("allow");
      if (input === "S" || input === "Y") return answerPermission("always");
      if (input === "n" || input === "N" || key.escape) return answerPermission("deny");
      if (input === "e" || input === "E") return startEditPermission();
      if (key.tab) return cycleFocus();
      if (focus === "chat") chatKeys(input, key);
      if (focus === "sidebar") sidebarKeys(input, key);
      return;
    }

    if (key.tab && !(focus === "input" && suggestionOpen)) return cycleFocus();

    if (focus === "sidebar") return sidebarKeys(input, key);
    if (focus === "chat") return chatKeys(input, key);
    if (focus === "logs") return logsKeys(input, key);
    inputKeys(input, key);
  });

  function cycleFocus(extra = 0) {
    const order: Focus[] = [
      "input",
      ...(sidebarW && !state.sidebarMini ? (["sidebar"] as Focus[]) : []),
      "chat",
      ...(logsRef.current ? (["logs"] as Focus[]) : []),
    ];
    const next = order[(order.indexOf(focus) + 1 + extra) % order.length]!;
    setFocus(next);
    if (next === "chat" && !selectedTool && toolIds.length) {
      const last = toolIds[toolIds.length - 1]!;
      setSelectedTool(last);
      ensureVisible(last);
    }
    if (next !== "sidebar") setSearch(undefined);
  }

  function sidebarKeys(input: string, key: Parameters<Parameters<typeof useInput>[0]>[1]) {
    const items = sidebarItems(tab, search);
    if (search !== undefined) {
      if (key.escape) return setSearch(undefined);
      if (key.return) return openConversation(sidebarCursor);
      if (key.backspace || key.delete) {
        setSearch(search.slice(0, -1));
        return setSidebarCursor(1);
      }
      if (key.upArrow) return setSidebarCursor((c) => Math.max(0, c - 1));
      if (key.downArrow) return setSidebarCursor((c) => Math.min(items.length - 1, c + 1));
      if (input && !key.ctrl && !key.meta) {
        setSearch(search + input);
        setSidebarCursor(1);
      }
      return;
    }
    if (confirmClear) {
      if (input === "s" || input === "y" || key.return) return clearConversations();
      return setConfirmClear(false);
    }
    if (confirmDelete !== undefined) {
      if (input === "s" || input === "y" || key.return) return deleteConversation(confirmDelete);
      return setConfirmDelete(undefined);
    }
    if (input === "d" || key.delete) return sidebarCursor > 0 ? setConfirmDelete(sidebarCursor) : undefined;
    if (input === "L") return setConfirmClear(true);
    if (key.escape) return setFocus("input");
    if (key.upArrow || input === "k") return setSidebarCursor((c) => Math.max(0, c - 1));
    if (key.downArrow || input === "j") return setSidebarCursor((c) => Math.min(items.length - 1, c + 1));
    if (key.return) return openConversation(sidebarCursor);
    if (input === "/") return setSearch("");
    if (input === "n") return newConversation();
  }

  function chatKeys(input: string, key: Parameters<Parameters<typeof useInput>[0]>[1]) {
    const idx = selectedTool ? toolIds.indexOf(selectedTool) : -1;
    const select = (i: number) => {
      const id = toolIds[i];
      if (!id) return;
      setSelectedTool(id);
      ensureVisible(id);
    };
    if (key.escape) return setFocus("input");
    if (key.upArrow || input === "k") return select(idx <= 0 ? 0 : idx - 1);
    if (key.downArrow || input === "j") return select(idx < 0 ? toolIds.length - 1 : Math.min(toolIds.length - 1, idx + 1));
    if ((key.return || input === " ") && selectedTool) return runAction(selectedTool);
    if (key.home || input === "g") return setScroll(maxScroll);
    if (key.end || input === "G") return setScroll(0);
    if (input && !key.ctrl && !key.meta && input.length === 1 && /[^\s]/.test(input) && !"jkgG".includes(input)) {
      setFocus("input");
      setEditor((e) => ed.insert(e, input));
    }
  }

  function inputKeys(input: string, key: Parameters<Parameters<typeof useInput>[0]>[1]) {
    if (suggestionOpen) {
      if (key.upArrow) return setSuggestIndex(Math.max(0, suggestSel - 1));
      if (key.downArrow) return setSuggestIndex(Math.min(suggestions.length - 1, suggestSel + 1));
      if (key.tab) return void acceptSuggestion();
      if (key.return && !key.shift && !key.meta) {
        // Like Claude Code: Enter on a "/" suggestion runs that command straight away.
        const item = suggestions[suggestSel];
        if (token?.kind === "/" && item) {
          const args = editor.value.slice(editor.cursor).replace(/^\S*/, "");
          return submit(ed.setText(item.label + args));
        }
        if (acceptSuggestion()) return;
      }
      if (key.escape && token) return setDismissed(`${token.kind}${token.start}`);
    }
    if (key.escape) {
      if (editingPermission) {
        setEditingPermission(false);
        setEditor(drafts.current.get(`${tab.id}:before-edit`) ?? ed.emptyEditor);
        return;
      }
      if (tab.busy) return sessions.current.get(tab.id)?.interrupt();
      if (clampedScroll > 0) return setScroll(0);
      return;
    }
    if (key.return && !key.shift && !key.meta) return submit();
    if ((key.backspace || key.delete) && !editor.value && (attachments[tab.id]?.length ?? 0) > 0) {
      setAttachments((a) => ({ ...a, [tab.id]: (a[tab.id] ?? []).slice(0, -1) }));
      return;
    }
    if (!editor.value.includes("\n") && (key.upArrow || key.downArrow) && !editingPermission) {
      const h = history.current;
      if (key.upArrow && historyPos.current < h.length - 1) {
        historyPos.current++;
        setEditor(ed.setText(h[historyPos.current]!));
      } else if (key.downArrow && historyPos.current >= 0) {
        historyPos.current--;
        setEditor(historyPos.current < 0 ? ed.emptyEditor : ed.setText(h[historyPos.current]!));
      }
      return;
    }
    const next = editKey(editor, input, key, true);
    if (next) {
      setEditor(next);
      setSuggestIndex(0);
      if (dismissed && !ed.activeToken(next)) setDismissed(undefined);
    }
  }

  // ----------------------------------------------------------- render

  const headRows = headerRows(state, cols, t, frames[frame % frames.length]!);
  const sideRows = !sidebarW
    ? []
    : state.sidebarMini
      ? buildMiniSidebar(tab, middleH, t)
      : buildSidebar(tab, { focused: focus === "sidebar", cursor: sidebarCursor, search, confirmDelete, confirmClear, tickets: state.tickets ? pendingTickets : undefined }, sidebarW, middleH, t);

  let visible: Row[];
  // Layout row shown at the top of the chat pane (screen row 3).
  const chatStart = Math.max(0, layout.rows.length - chatH - clampedScroll);
  if (overlay) {
    visible = [blankRow(), blankRow(), ...overlayRows(overlay)];
  } else {
    visible = layout.rows.slice(chatStart, chatStart + chatH);
    if (clampedScroll > 0 && visible.length === chatH) {
      visible[visible.length - 1] = {
        segs: [{ text: `↓ ${clampedScroll} linhas abaixo · clique, End ou esc volta ao fim`, fg: t.accent, bold: true }],
        action: "bottom",
      };
    }
  }
  const chatRowSegs = (r: Row): Seg[] => [{ text: "  " }, ...fit(withBg(r), chatW, r.bg), { text: "  " }];
  const chatRows: Row[] = [blankRow(), ...visible].map((r, i) => {
    const cols = selection && !overlay && i > 0 ? selectedCols(selection, chatStart + i - 1) : undefined;
    const segs = chatRowSegs(r);
    return { segs: cols ? highlightSegs(segs, cols[0], cols[1], t.selected, t.white) : segs, bg: t.bg, action: r.action };
  });

  const logsFinal: Row[] = logsRef.current
    ? logsRows(logsRef.current, { ...logsView, focused: focus === "logs" }, chatW, logsH, tab.cwd, t).map((r) => ({
        segs: [{ text: "  " }, ...r.segs, { text: "  " }],
        bg: t.bg,
        action: r.action,
      }))
    : [];

  /** Preview of the code at a stack-trace location. */
  function sourceRows(path: string, line: number): Row[] {
    const boxW = Math.min(120, chatW - 2);
    const inner = boxW - 4;
    const lines = readLines(path);
    const around = Math.max(4, Math.floor((chatH - 10) / 2));
    const from = Math.max(1, line - around);
    const to = Math.min(lines.length, line + around);
    const numW = String(to).length;
    const lang = path.match(/\.(\w+)$/)?.[1] ?? "";
    const body: Row[] = [];
    for (let n = from; n <= to; n++) {
      const here = n === line;
      const bg = here ? t.warnBg : t.codeBg;
      const segs: Seg[] = [
        { text: `${here ? "▶" : " "}${String(n).padStart(numW)}  `, fg: here ? t.yellow : t.dim },
        ...highlight(lines[n - 1] ?? "", lang, t),
      ];
      body.push({ segs: fit(segs, inner, bg).map((s) => ({ ...s, bg: s.bg ?? bg })) });
    }
    if (!lines.length) body.push({ segs: [{ text: "não consegui ler o arquivo", fg: t.red }] });
    body.push(blankRow(), {
      segs: [
        { text: ` ${I.chat} mencionar no chat `, fg: t.bg, bg: t.accent, bold: true, action: "srcmention" },
        { text: "   " },
        { text: "⏎ / @ menciona · esc fecha", fg: t.dim },
      ],
    });
    return boxRows(`${shortPath(path, tab.cwd)}:${line}`, body, chatW, t, boxW);
  }

  function overlayRows(o: Overlay): Row[] {
    if (o.kind === "source") return sourceRows(o.path, o.line);
    if (o.kind === "agent-edit") {
      const boxW = Math.max(40, chatOuterW - 8);
      const inner = boxW - 4;
      const all = codeEditorRows(o.ce, inner, t, "salvar");
      // Header and footer stay; the lines scroll to keep the cursor in view.
      const room = Math.max(3, chatH - 7);
      const lines = all.slice(1, -1);
      const cur = o.ce.editor.value.slice(0, o.ce.editor.cursor).split("\n").length - 1;
      const top = Math.max(0, Math.min(cur - Math.floor(room / 2), lines.length - room));
      const body: Row[] = [all[0]!, ...lines.slice(top, top + room), all[all.length - 1]!];
      body.push({ segs: [{ text: `${tildePath(o.path)}  ·  esc volta à lista`, fg: t.dim }] });
      return boxRows(o.back === "tickets" ? `${I.ticket} ticket` : o.back === "flows" ? `${I.tools} orquestração` : `${I.agent} agente`, body, chatOuterW, t, boxW);
    }
    const boxW = Math.min(72, chatOuterW - 4);
    const inner = boxW - 4;
    if (o.kind === "flows") {
      const nameW = Math.max(6, ...flows.map((f) => f.name.length + (f.project ? 10 : 0))) + 2;
      const items: ListItem[] = flows.map((f) => ({
        label: `${(f.name + (f.project ? " (projeto)" : "")).padEnd(nameW)}${f.description}`,
        detail: TRIGGER_LABEL[f.trigger].replace(" (regra para todo agente)", ""),
      }));
      const sel = flows[o.index];
      const body: Row[] = [...listRows(items, o.index, inner, t, Math.max(3, chatH - 16), "flowpick")];
      if (!flows.length) body.push(...paragraph("Nenhuma orquestração ainda. Crie uma com n.", inner, t.dim));
      body.push(blankRow());
      if (sel) {
        body.push({ segs: [{ text: `quando: ${TRIGGER_LABEL[sel.trigger]}`, fg: sel.trigger === "manual" ? t.dim : t.yellow }] });
        if (sel.trigger === "sempre") body.push(...paragraph(sel.body.split("\n").slice(0, 6).join(" · "), inner, t.text));
        for (const st of sel.steps.slice(0, 8)) {
          body.push({ segs: [{ text: "  " }, ...(st.shell ? [{ text: "$ ", fg: t.yellow }, { text: st.text, fg: t.text }] : [{ text: `› ${st.text}`, fg: t.text, italic: true }])] });
        }
        body.push(...paragraph(tildePath(sel.path), inner, t.dim), blankRow());
        body.push({
          segs: [
            ...(sel.steps.length && sel.trigger !== "sempre" ? [{ text: " ▶ rodar agora ", fg: t.bg, bg: t.green, bold: true, action: `flowrun:${o.index}` }, { text: "  " }] : []),
            { text: ` ${I.edit} editar .md `, fg: t.bg, bg: t.yellow, bold: true, action: `flowedit:${o.index}` },
            { text: "  " },
            { text: ` ${I.plus} nova `, fg: t.bg, bg: t.blue, bold: true, action: "flownew" },
          ],
        });
      }
      body.push({ segs: [{ text: "⏎ roda · e edita · n nova · $ = comando, texto = instrução pro Claude", fg: t.dim }] });
      return boxRows(`${I.tools} orquestração`, body, chatOuterW, t, boxW);
    }
    if (o.kind === "tickets") {
      const list = ticketsShown(o.all);
      /** Resolution time of the project's delivered tickets. */
      const statsRow = (): Row => {
        const st = ticketStats(projectTickets);
        if (!st.delivered) return { segs: [{ text: `${I.gauge} tempo de entrega: nenhum ticket finalizado ainda`, fg: t.dim }] };
        return {
          segs: [
            { text: `${I.gauge} média `, fg: t.dim },
            { text: formatDuration(st.average!), fg: t.green, bold: true },
            { text: "  ·  mediana ", fg: t.dim },
            { text: formatDuration(st.median!), fg: t.green, bold: true },
            { text: `  ·  ${st.delivered} entregue${st.delivered > 1 ? "s" : ""}  ·  ${pendingTickets.length} pendente${pendingTickets.length === 1 ? "" : "s"}`, fg: t.dim },
          ],
        };
      };
      const color = (st: TicketStatus) => (st === "finalizado" ? t.green : st === "cancelado" ? t.dim : t.yellow);
      const rows: Row[] = list.slice(Math.max(0, Math.min(o.index - (chatH - 14) + 1, list.length - (chatH - 13)))).slice(0, Math.max(3, chatH - 13)).map((x) => {
        const i = list.indexOf(x);
        const sel = i === o.index;
        const bg = sel ? t.selected : undefined;
        return {
          segs: [
            { text: sel ? "▸ " : "  ", fg: t.accent },
            { text: `#${String(x.id).padEnd(4)}`, fg: t.dim },
            { text: x.status.padEnd(11), fg: color(x.status) },
            { text: (x.minutes !== undefined ? formatDuration(x.minutes) : "").padEnd(12), fg: t.dim },
            { text: x.title, fg: sel ? t.white : t.text },
          ],
          bg,
          action: `ticketpick:${i}`,
        };
      });
      const sel = list[o.index];
      const body: Row[] = [
        {
          segs: [
            { text: o.all ? "  pendentes " : " ● pendentes ", fg: o.all ? t.dim : t.white, bold: !o.all, action: "ticketfilter:0" },
            { text: o.all ? " ● todos " : "  todos ", fg: o.all ? t.white : t.dim, bold: o.all, action: "ticketfilter:1" },
            { text: `   ${project}`, fg: t.dim },
          ],
        },
        statsRow(),
        { segs: [{ text: "─".repeat(inner), fg: t.line }] },
        ...rows,
      ];
      if (!list.length) body.push(...paragraph(o.all ? "Nenhum ticket neste projeto ainda." : "Nenhuma demanda pendente. O Claude abre um ticket quando você pede um trabalho.", inner, t.dim));
      body.push(blankRow());
      if (sel) {
        if (sel.scope) body.push(...paragraph(`Escopo: ${sel.scope}`, inner, t.text));
        if (sel.result) body.push(...paragraph(`${sel.status === "cancelado" ? "Motivo" : "Solução"}: ${sel.result}`, inner, color(sel.status)));
        const opened = parseWhen(sel.created);
        const when =
          sel.status === "finalizado" && sel.delivered
            ? `aberto ${shortWhen(sel.created)} · entregue ${shortWhen(sel.delivered)}${sel.minutes !== undefined ? ` (${formatDuration(sel.minutes)})` : ""}`
            : sel.status === "pendente" && opened
              ? `aberto ${shortWhen(sel.created)} · há ${formatDuration(Math.max(0, Math.round((Date.now() - opened.getTime()) / 60_000)))}`
              : `aberto ${shortWhen(sel.created)} · ${sel.status} ${shortWhen(sel.updated)}`;
        body.push(...paragraph(`${when} · ${basename(sel.path)}`, inner, t.dim), blankRow());
        body.push({
          segs: [
            { text: ` ${I.done} finalizar `, fg: t.bg, bg: t.green, bold: true, action: "ticketset:finalizado" },
            { text: " " },
            { text: ` ${I.close} cancelar `, fg: t.bg, bg: t.red, bold: true, action: "ticketset:cancelado" },
            { text: " " },
            { text: ` ${I.todo} pendente `, fg: t.bg, bg: t.yellow, bold: true, action: "ticketset:pendente" },
            { text: " " },
            { text: ` ${I.edit} nota `, fg: t.bg, bg: t.blue, bold: true, action: "ticketedit" },
          ],
        });
      }
      body.push({ segs: [{ text: "f finaliza · c cancela · p reabre · ⏎ nota · n novo · tab filtro", fg: t.dim }] });
      return boxRows(`${I.ticket} tickets`, body, chatOuterW, t, boxW);
    }
    if (o.kind === "agents") {
      const nameW = Math.max(6, ...agents.map((a) => a.name.length + (a.project ? 10 : 0))) + 2;
      const items: ListItem[] = [
        { label: `${state.agent ? "  " : "● "}${"Padrão".padEnd(nameW)}conciso e econômico`, detail: "" },
        ...agents.map((a) => ({
          label: `${a.id === state.agent ? "● " : "  "}${(a.name + (a.project ? " (projeto)" : "")).padEnd(nameW)}${a.description}`,
          detail: "",
        })),
      ];
      const sel = o.index ? agents[o.index - 1] : undefined;
      const facts = sel ? [sel.model && `modelo ${sel.model}`, sel.effort && `esforço ${sel.effort}`].filter(Boolean).join(" · ") : "";
      const body: Row[] = [
        ...listRows(items, o.index, inner, t, Math.max(3, chatH - 10), "agentpick"),
        blankRow(),
        ...paragraph(sel ? tildePath(sel.path) + (facts ? `  ·  ${facts}` : "") : "Sem arquivo: o estilo conciso padrão do Phoenix A.", inner, t.dim),
        blankRow(),
        {
          segs: [
            { text: " ⏎ usar ", fg: t.bg, bg: t.green, bold: true, action: `agentpick:${o.index}` },
            { text: "  " },
            ...(sel ? [{ text: ` ${I.edit} editar .md `, fg: t.bg, bg: t.yellow, bold: true, action: `agentedit:${o.index}` }, { text: "  " }] : []),
            { text: ` ${I.plus} novo `, fg: t.bg, bg: t.blue, bold: true, action: "agentnew" },
            { text: "   e editar · n novo · esc fecha", fg: t.dim },
          ],
        },
      ];
      return boxRows(`${I.agent} agentes`, body, chatOuterW, t, boxW);
    }
    if (o.kind === "palette") {
      const body: Row[] = [
        { segs: [{ text: "❯ ", fg: t.accent }, { text: o.query, fg: t.white }, { text: "▌", fg: t.accent }] },
        { segs: [{ text: "─".repeat(inner), fg: t.line }] },
        ...listRows(paletteFiltered, o.index, inner, t, Math.max(3, chatH - 8), "palette"),
      ];
      if (!paletteFiltered.length) body.push({ segs: [{ text: "  nada encontrado", fg: t.dim }] });
      return boxRows("comandos", body, chatOuterW, t, boxW);
    }
    if (o.kind === "prompt") {
      const body: Row[] = [
        { segs: [{ text: o.title, fg: t.text }] },
        blankRow(),
        ...inputRows({ editor: o.purpose === "secret" ? { ...o.editor, value: "•".repeat(o.editor.value.length) } : o.editor, focused: true, hint: hint(t, [["⏎", "confirma"], ["esc", "cancela"]]), maxLines: 1 }, inner, t),
      ];
      if (o.error) body.push({ segs: [{ text: o.error, fg: t.red }] });
      return boxRows(o.purpose === "new-tab" ? "nova aba" : o.purpose === "secret" ? "segredo" : o.purpose === "new-agent" ? "novo agente" : o.purpose === "new-flow" ? "nova orquestração" : o.purpose === "new-ticket" ? "novo ticket" : o.purpose === "ticket-result" ? "ticket" : "modelo", body, chatOuterW, t, boxW);
    }
    const keys: [string, string][] = [
      ["⏎", "enviar"],
      ["⇧⏎ / alt+⏎", "nova linha"],
      ["esc / ^c", "cancelar resposta"],
      ["tab", "focar entrada → painel → chat"],
      ["⇧tab", "modo AGENTE / CHAT"],
      ["↑ ↓", "histórico (entrada) · navegar (painel/chat)"],
      ["⏎ no chat", "expandir/recolher ferramenta"],
      ["pgup / pgdn", "rolar o chat"],
      ["/ no painel", "buscar conversas"],
      ["^n", "nova conversa"],
      ["alt+1…9", "trocar de aba"],
      ["^k", "paleta de comandos"],
      ["^g", "agentes (foco, analítico, tutor…)"],
      ["/tickets", "demandas: finalizar, cancelar, reabrir"],
      ["/orquestracao", "regras e fluxos para todo agente"],
      ["^b", "mostrar/ocultar painel"],
      ["^t", "trocar tema"],
      ["^q", "sair"],
      ["s S n e", "responder pedido de permissão"],
      ["@arquivo", "citar arquivo · /comando · !shell"],
    ];
    const body: Row[] = keys.map(([k, d]) => ({
      segs: [
        { text: k.padEnd(14), fg: t.accent },
        { text: d, fg: t.text },
      ],
    }));
    body.push(blankRow(), ...paragraph("Qualquer tecla fecha.", inner, t.dim));
    return boxRows("ajuda", body, chatOuterW, t, boxW);
  }

  const divider: Row[] = Array.from({ length: middleH }, () => ({ segs: [{ text: "│", fg: t.line }], bg: t.panel }));
  const suggestFinal: Row[] = suggestRows.map((r) => ({
    segs: [{ text: "  ", bg: t.bg }, ...fit(withBg(r), chatOuterW - 4, r.bg)],
    bg: t.bg,
    action: r.action,
  }));
  const inputFinal: Row[] = inputBox.map((r) => ({ segs: [{ text: " ", bg: t.bg }, ...withBg(r)], bg: t.bg, action: r.action }));
  const statusFinal = [statusRow(tab, cols, t, {
      defaultModel: activeAgent?.model ?? state.defaultModel,
      effort: activeAgent?.effort ?? state.effort,
      // The bar follows the model in use: Grok's weekly pool, Claude's plan, or none for Copilot.
      limits: (() => {
        const agent = acpProviderFor(tab.modelOverride ?? activeAgent?.model ?? state.defaultModel)?.agent;
        return agent === "grok" ? state.grokLimits : agent ? undefined : state.limits;
      })(),
      saved: state.saved,
      agent: activeAgent?.name,
    })];

  // Hit map for the mouse: same geometry as the JSX below.
  const hits: Hit[] = [];
  const chatX = sidebarW ? sidebarW + 1 : 0;
  collectHits(hits, headRows, 0, 0, cols);
  if (sidebarW) collectHits(hits, sideRows, 0, 2, sidebarW);
  collectHits(hits, chatRows, chatX, 2, chatOuterW);
  collectHits(hits, logsFinal, chatX, 3 + chatH, chatOuterW);
  collectHits(hits, suggestFinal, chatX, 3 + chatH + logsH, chatOuterW);
  collectHits(hits, attachRows, chatX, 3 + chatH + logsH + suggestRows.length, chatOuterW);
  collectHits(hits, inputFinal, chatX, 3 + chatH + logsH + suggestRows.length + attachRows.length, chatOuterW);
  collectHits(hits, statusFinal, 0, height - 1, cols);
  hitsRef.current = hits;

  mouseRef.current = (e: MouseEvent) => {
    // Dragging in the chat selects text; releasing copies it.
    const chatPoint = (): Point => ({
      row: chatStart + Math.max(0, Math.min(chatH - 1, e.y - 3)),
      col: Math.max(0, Math.min(chatOuterW - 1, e.x - chatX)),
    });
    if (e.kind === "drag" && selAnchor.current) return setSelection({ a: selAnchor.current, b: chatPoint() });
    if (e.kind === "release" && selAnchor.current) {
      selAnchor.current = undefined;
      const text = selection ? selectionText(selection, (row) => layout.rows[row] && chatRowSegs(layout.rows[row]!)) : "";
      if (text) copyToClipboard(text).then(() => notice(`${I.copy} copiado: ${text.split("\n").length} linha(s)`));
      return;
    }
    if (e.kind === "press" && e.button === 0) {
      const inChat = !overlay && e.y >= 3 && e.y < 3 + chatH && e.x >= chatX && e.x < chatX + chatOuterW;
      selAnchor.current = inChat ? chatPoint() : undefined;
      if (selection) setSelection(undefined);
    }
    if (e.kind === "wheel-up" || e.kind === "wheel-down") {
      const dir = e.kind === "wheel-up" ? -1 : 1;
      if (overlay?.kind === "palette") {
        setOverlay({ ...overlay, index: Math.max(0, Math.min(paletteFiltered.length - 1, overlay.index + dir)) });
      } else if (logsRef.current && e.x >= chatX && e.y >= 3 + chatH && e.y < 3 + chatH + logsH) {
        const max = Math.max(0, shownLines(logsRef.current, logsView.errorsOnly).length - (logsH - 1));
        setLogsView((v) => ({ ...v, scroll: Math.max(0, Math.min(max, v.scroll - dir * 3)) }));
      } else if (sidebarW && e.x < sidebarW && e.y >= 2) {
        const max = sidebarItems(tab, search).length - 1;
        setSidebarCursor((c) => Math.max(0, Math.min(max, c + dir)));
      } else {
        setScroll((s) => Math.max(0, Math.min(maxScroll, Math.min(s, maxScroll) - dir * 3)));
      }
      return;
    }
    if (e.kind !== "press" || e.button !== 0) return;
    if (overlay?.kind === "help") return setOverlay(null);
    const hit = findHit(hitsRef.current, e.x, e.y);
    if (!hit) {
      if (overlay) setOverlay(null);
      return;
    }
    const pos = hit.action.match(/^ce:pos:(\d+):(\d+)$/);
    if (pos) return placeCodeCursor(Number(pos[1]), Number(pos[2]) + (e.x - hit.x0));
    const eol = hit.action.match(/^ce:eol:(\d+)$/);
    if (eol) return placeCodeCursor(Number(eol[1]), "end");
    runAction(hit.action);
  };

  function runAction(action: string) {
    const [kind, ...restParts] = action.split(":");
    const rest = restParts.join(":");
    switch (kind) {
      case "tab":
        return switchTab(Number(rest));
      case "tabclose": {
        const target = state.tabs[Number(rest)];
        return target ? closeTab(target) : undefined;
      }
      case "newtab":
        return openNewTabPrompt();
      case "help":
        return setOverlay({ kind: "help" });
      case "mode":
        return setMode(tab.mode === "agent" ? "chat" : "agent");
      case "palette":
        if (rest && overlay?.kind === "palette") {
          const item = paletteFiltered[Number(rest)];
          setOverlay(null);
          item?.run();
          return;
        }
        return setOverlay({ kind: "palette", query: "", index: 0 });
      case "sidebar":
        return dispatch({ type: "toggle-sidebar" });
      case "theme":
        return cycleTheme();
      case "quit":
        return quit();
      case "focus":
        if (overlay) return;
        return setFocus("input");
      case "bottom":
        return setScroll(0);
      case "sidebar-expand":
        return dispatch({ type: "set-sidebar-mini", mini: false });
      case "convdel":
        setFocus("sidebar");
        setSidebarCursor(Number(rest));
        return setConfirmDelete(Number(rest));
      case "convdel-yes":
        return deleteConversation(Number(rest));
      case "convdel-no":
        return setConfirmDelete(undefined);
      case "conv":
        if (state.sidebarMini) dispatch({ type: "set-sidebar-mini", mini: false });
        setConfirmDelete(undefined);
        setFocus("sidebar");
        setSidebarCursor(Number(rest));
        return void openConversation(Number(rest));
      case "search":
        if (state.sidebarMini) dispatch({ type: "set-sidebar-mini", mini: false });
        setFocus("sidebar");
        return setSearch("");
      case "tool":
        setFocus("chat");
        setSelectedTool(action);
        return dispatch({ type: "toggle-tool", tabId: tab.id, toolId: rest });
      case "group":
        setFocus("chat");
        setSelectedTool(action);
        return toggleGroup(action);
      case "perm":
        if (!tab.permission || editingPermission) return;
        if (rest === "s") return answerPermission("allow");
        if (rest === "S") return answerPermission("always");
        if (rest === "n") return answerPermission("deny");
        if (rest === "e") return startEditPermission();
        return;
      case "suggest": {
        const item = suggestions[Number(rest)];
        if (item && token?.kind === "/") return submit(ed.setText(item.label));
        if (item && token) {
          setEditor(ed.replaceToken(editor, token.start, item.label + " "));
          setSuggestIndex(0);
          setFocus("input");
        }
        return;
      }
      case "rmimg":
        return setAttachments((a) => ({ ...a, [tab.id]: (a[tab.id] ?? []).filter((_, i) => i !== Number(rest)) }));
      case "undo":
        return undoTurn(rest);
      case "logs": {
        if (rest === "errors") return setLogsView((v) => ({ ...v, errorsOnly: !v.errorsOnly, scroll: 0 }));
        if (rest === "investigate") return investigate();
        if (rest === "clear") return logsRef.current?.clear();
        if (rest === "close") return closeLogs();
        if (rest.startsWith("sel:")) {
          setFocus("logs");
          const i = Number(rest.slice(4));
          return setLogsView((v) => ({ ...v, selected: v.selected === i ? undefined : i }));
        }
        return;
      }
      case "src": {
        const line = Number(rest.slice(0, rest.indexOf(":")));
        return setOverlay({ kind: "source", path: rest.slice(rest.indexOf(":") + 1), line });
      }
      case "srcmention":
        return overlay?.kind === "source" ? mentionSource(overlay.path, overlay.line) : undefined;
      case "cedit":
        return startCodeEdit(rest);
      case "ce":
        if (overlay?.kind === "agent-edit") return rest === "save" ? saveAgentFile(overlay) : openAgents();
        return rest === "save" ? saveCodeEdit() : cancelCodeEdit();
      case "agents":
        return openAgents();
      case "agentpick": {
        if (overlay?.kind !== "agents") return;
        const i = Number(rest);
        // First click selects, a click on the selected row uses it.
        if (i !== overlay.index) return setOverlay({ ...overlay, index: i });
        setOverlay(null);
        return setAgent(i ? agents[i - 1]?.id : undefined);
      }
      case "agentedit": {
        const a = agents[Number(rest) - 1];
        return a ? editAgentFile(a.path) : undefined;
      }
      case "tickets":
        return openTickets();
      case "flow": {
        const [verb, id] = [rest.slice(0, rest.indexOf(":")), rest.slice(rest.indexOf(":") + 1)];
        if (verb === "skip") return skipFlow(tab.id, id);
        return void runFlow(tab.id, id);
      }
      case "flowpick": {
        if (overlay?.kind !== "flows") return;
        const i = Number(rest);
        if (i !== overlay.index) return setOverlay({ ...overlay, index: i });
        const f = flows[i];
        if (!f) return;
        if (f.trigger === "sempre" || !f.steps.length) return editAgentFile(f.path, "flows");
        setOverlay(null);
        return runFlowNow(f);
      }
      case "flowrun": {
        const f = flows[Number(rest)];
        setOverlay(null);
        return f ? runFlowNow(f) : undefined;
      }
      case "flowedit": {
        const f = flows[Number(rest)];
        return f ? editAgentFile(f.path, "flows") : undefined;
      }
      case "convclear":
        setFocus("sidebar");
        return setConfirmClear(true);
      case "convclear-yes":
        return clearConversations();
      case "convclear-no":
        return setConfirmClear(false);
      case "flownew":
        return setOverlay({ kind: "prompt", purpose: "new-flow", title: "Nome da orquestração (ex.: Entrega)", editor: ed.emptyEditor });
      case "ticketopen": {
        const x = allTickets.find((y) => y.id === Number(rest));
        if (!x) return;
        const list = ticketsShown(x.status !== "pendente");
        return setOverlay({ kind: "tickets", index: Math.max(0, list.indexOf(x)), all: x.status !== "pendente" });
      }
      case "ticketfilter":
        return overlay?.kind === "tickets" ? setOverlay({ ...overlay, all: rest === "1", index: 0 }) : undefined;
      case "ticketpick":
        return overlay?.kind === "tickets" ? setOverlay({ ...overlay, index: Number(rest) }) : undefined;
      case "ticketset":
      case "ticketedit": {
        if (overlay?.kind !== "tickets") return;
        const x = ticketsShown(overlay.all)[overlay.index];
        if (!x) return;
        return kind === "ticketedit" ? editAgentFile(x.path, "tickets") : askTicketResult(x, rest as TicketStatus);
      }
      case "agentnew":
        return setOverlay({ kind: "prompt", purpose: "new-agent", title: "Nome do novo agente (ex.: Revisor)", editor: ed.emptyEditor });
      case "usage":
        if (acpProviderFor(tab.modelOverride ?? state.defaultModel)?.agent === "copilot") {
          return notice("o Copilot não informa o uso do plano por aqui; veja em github.com/settings/copilot");
        }
        if (isGrokModel(tab.modelOverride ?? state.defaultModel)) {
          return grokUsage().then((limits) => {
            if (!limits) return notice("o Grok não informou o uso do plano agora", "error");
            dispatch({ type: "set-limits", limits });
            notice(`Grok: ${Math.round(limits.week! * 100)}% da cota semanal usada${limits.weekResets ? `, renova em ${new Date(limits.weekResets * 1000).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` : ""}`);
          });
        }
        if (tab.busy) return notice("espere a resposta terminar para ver o uso detalhado");
        return send(tab, "/usage");
      case "copy": {
        const text = copyStore.get(action);
        if (text === undefined) return;
        copyToClipboard(text).then(() => {
          setCopied(action);
          setTimeout(() => setCopied((c) => (c === action ? undefined : c)), 1500);
        });
        return;
      }
    }
  }

  return (
    <Box flexDirection="column" width={cols} height={height}>
      <Rows rows={headRows} width={cols} height={2} bg={t.bg} />
      <Box flexDirection="row" height={middleH}>
        {sidebarW > 0 && (
          <>
            <Box flexDirection="column" width={sidebarW}>
              <Rows rows={sideRows} width={sidebarW} height={middleH} bg={t.panel} />
            </Box>
            <Box flexDirection="column" width={1}>
              <Rows rows={divider} width={1} height={middleH} />
            </Box>
          </>
        )}
        <Box flexDirection="column" width={chatOuterW}>
          <Rows rows={chatRows} width={chatOuterW} height={chatH + 1} bg={t.bg} />
          <Rows rows={logsFinal} width={chatOuterW} height={logsH} bg={t.bg} />
          <Rows rows={suggestFinal} width={chatOuterW} height={suggestRows.length} bg={t.bg} />
          <Rows rows={attachRows} width={chatOuterW} height={attachRows.length} bg={t.bg} />
          <Rows rows={inputFinal} width={chatOuterW} height={inputBox.length} bg={t.bg} />
        </Box>
      </Box>
      <Rows rows={statusFinal} width={cols} height={1} />
    </Box>
  );
}

/** Copies a row's background onto its segments, so it survives being nested in another row. */
function withBg(r: Row): Seg[] {
  return r.bg ? r.segs.map((s) => (s.bg ? s : { ...s, bg: r.bg })) : r.segs;
}

/** Shared text-editing keys for the main input and the prompt overlay. */
/** /home/me/x → ~/x, for paths shown in the UI. */
function tildePath(path: string): string {
  const home = process.env.HOME ?? "";
  return home && path.startsWith(home + "/") ? "~" + path.slice(home.length) : path;
}

/** A key in the code editor: auto-indent, tab indents, ⇧tab dedents, arrows move between lines. */
function codeKey(e: ed.Editor, input: string, key: Parameters<Parameters<typeof useInput>[0]>[1]): ed.Editor | undefined {
  if (key.return) {
    const lineStart = e.value.lastIndexOf("\n", e.cursor - 1) + 1;
    const indent = e.value.slice(lineStart).match(/^[ \t]*/)?.[0] ?? "";
    return ed.insert(e, "\n" + indent);
  }
  if (key.tab && !key.shift) return ed.insert(e, "  ");
  if (key.tab && key.shift) {
    const lineStart = e.value.lastIndexOf("\n", e.cursor - 1) + 1;
    const n = e.value.slice(lineStart, lineStart + 2).match(/^ {1,2}/)?.[0].length ?? 0;
    return n ? { value: e.value.slice(0, lineStart) + e.value.slice(lineStart + n), cursor: Math.max(lineStart, e.cursor - n) } : e;
  }
  if (key.upArrow || key.downArrow) return ed.vertical(e, key.upArrow ? -1 : 1) ?? e;
  return editKey(e, input, key, true);
}

function editKey(
  e: ed.Editor,
  input: string,
  key: Parameters<Parameters<typeof useInput>[0]>[1],
  multiline: boolean,
): ed.Editor | undefined {
  if (multiline && ((key.return && (key.shift || key.meta)) || (key.ctrl && input === "j"))) return ed.insert(e, "\n");
  if (key.backspace || (key.ctrl && input === "h")) return ed.backspace(e);
  if (key.delete) return ed.del(e);
  if (key.leftArrow) return ed.left(e);
  if (key.rightArrow) return ed.right(e);
  if (key.upArrow && multiline) return ed.vertical(e, -1);
  if (key.downArrow && multiline) return ed.vertical(e, 1);
  if (key.home || (key.ctrl && input === "a")) return ed.home(e);
  if (key.end || (key.ctrl && input === "e")) return ed.end(e);
  if (key.ctrl && input === "w") return ed.deleteWord(e);
  if (key.ctrl && input === "u") return ed.killLine(e);
  if (input && !key.ctrl && !key.meta && !key.return && !key.escape && !key.tab) return ed.insert(e, input);
  return undefined;
}

export type { Action };
