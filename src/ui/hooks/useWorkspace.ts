/**
 * Tabs, conversations and session settings: open/close/switch tabs, start or
 * load a conversation, delete conversations, undo a turn, and the settings
 * that restart idle sessions (mode, model, effort, secrets, filter, tickets).
 * Settings are saved to the config file whenever they change.
 */
import { spawn } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { useEffect } from "react";
import { restoreTurn } from "../../claude/edits.js";
import { loadConversation } from "../../claude/history.js";
import { addSecret } from "../../lib/redact.js";
import { shortPath } from "../../lib/sourceRefs.js";
import { expandHome, saveConfig, shortModel, tildePath } from "../../lib/system.js";
import { ticketsDir } from "../../lib/tickets.js";
import { newTab } from "../../state/reducer.js";
import { normalizeModelId } from "../../providers/deepseek.js";
import { acpProviderFor, sessionAgent } from "../../providers/index.js";
import type { Tab } from "../../state/types.js";
import { themes } from "../../theme.js";
import { sidebarItems } from "../sidebarRows.js";
import { EFFORTS } from "../app/commands.js";
import * as ed from "../editor.js";
import { I } from "../icons.js";
import type { AppCore } from "./useAppCore.js";
import type { Sessions } from "./useSessions.js";
import type { ViewState } from "./useViewState.js";

export function useWorkspace(core: AppCore, view: ViewState, sessions: Sessions) {
  const { state, dispatch, tab, notice } = core;
  const { stopSession, restartIdleSessions, refreshTab } = sessions;

  // Persist settings and open tabs.
  useEffect(() => {
    saveConfig({
      theme: state.theme,
      sidebar: state.sidebar,
      sidebarMini: state.sidebarMini,
      redact: state.redact,
      tabs: state.tabs.map((x) => x.cwd),
      tabModels: Object.fromEntries(state.tabs.flatMap((x) => (x.modelOverride ? [[x.cwd, x.modelOverride]] : []))),
      model: state.defaultModel,
      effort: state.effort,
      details: state.details,
      commands: state.commands,
      limits: state.limits,
      agent: state.agent,
      tickets: state.tickets,
      prune: state.prune,
    });
  }, [state.tickets, state.theme, state.sidebar, state.sidebarMini, state.redact, state.tabs.map((x) => `${x.cwd}=${x.modelOverride}`).join(), state.defaultModel, state.effort, state.details, state.commands, state.limits, state.agent, state.prune]);

  // ---- conversations

  const newConversation = () => {
    if (tab.busy) return notice("espere a resposta terminar (ou esc para cancelar) antes de trocar de conversa");
    stopSession(tab.id);
    dispatch({ type: "new-conversation", tabId: tab.id });
    view.clearReply(tab.id);
    view.setSelectedTool(undefined);
    view.setScroll(0);
    view.setFocus("input");
  };

  /** Opens the sidebar entry at `index` (0 = "nova conversa"). */
  const openConversation = async (index: number) => {
    const item = sidebarItems(tab, view.search)[index];
    if (!item) return;
    if (item === "new") return newConversation();
    if (item.id === tab.sessionId) return view.setFocus("input");
    if (tab.busy) return notice("espere a resposta terminar (ou esc para cancelar) antes de trocar de conversa");
    stopSession(tab.id);
    const blocks = await loadConversation(item.file);
    dispatch({ type: "load-conversation", tabId: tab.id, sessionId: item.id, blocks });
    view.clearReply(tab.id);
    view.setSelectedTool(undefined);
    view.setScroll(0);
    view.setSearch(undefined);
    view.setFocus("input");
  };

  /** Moves files to the trash with `gio trash`; `done(ok)` runs when it finishes. */
  const trash = (paths: string[], onMissing: string, done: (ok: boolean) => void) => {
    const proc = spawn("gio", ["trash", ...paths], { stdio: "ignore" });
    proc.on("error", () => notice(onMissing, "error"));
    proc.on("close", (code) => done(code === 0));
  };

  /** Moves a saved conversation (and its side folder) to the trash. */
  function deleteConversation(index: number) {
    view.setConfirmDelete(undefined);
    const item = sidebarItems(tab, view.search)[index];
    if (!item || item === "new") return;
    const targets = [item.file, item.file.replace(/\.jsonl$/, "")].filter((p) => existsSync(p));
    const target = tab;
    const search = view.search;
    trash(targets, "não consegui excluir: o comando gio não está disponível", (ok) => {
      if (!ok) return notice(`não consegui mover "${item.title}" para a lixeira`, "error");
      if (target.sessionId === item.id) newConversation();
      view.setSidebarCursor((c) => Math.max(0, Math.min(c, sidebarItems(target, search).length - 2)));
      notice(`${I.trash} "${item.title}" foi para a lixeira`);
      refreshTab(target);
    });
  }

  /** Moves every conversation of the project to the trash, except the one open now. */
  function clearConversations() {
    view.setConfirmClear(false);
    const target = tab;
    const items = target.conversations.filter((c) => c.id !== target.sessionId);
    if (!items.length) return notice("não há conversas para limpar");
    const targets = items.flatMap((c) => [c.file, c.file.replace(/\.jsonl$/, "")]).filter((p) => existsSync(p));
    trash(targets, "não consegui limpar: o comando gio não está disponível", (ok) => {
      if (!ok) notice("algumas conversas não foram para a lixeira", "error");
      else notice(`${I.broom} ${items.length} conversa${items.length === 1 ? "" : "s"} foram para a lixeira`);
      view.setSidebarCursor(0);
      refreshTab(target);
    });
  }

  /** Puts back the files Claude changed in the turn starting at `firstId`, and tells Claude. */
  function undoTurn(firstId: string) {
    if (tab.busy) return notice("espere a resposta terminar para desfazer");
    const { restored, skipped, undone } = restoreTurn(tab.blocks, firstId, tab.cwd);
    if (undone.length) {
      dispatch({ type: "undone", tabId: tab.id, toolIds: undone });
      dispatch({
        type: "add-context",
        tabId: tab.id,
        text: `[O usuário desfez suas últimas alterações; estes arquivos voltaram ao estado anterior: ${restored.join(", ")}]`,
      });
      notice(`${I.undo} desfeito: ${restored.join(", ")}`);
    }
    if (skipped.length) notice(`não desfiz (o arquivo mudou depois): ${skipped.join(", ")}`, "error");
  }

  /** Puts `@file:line` in the input, so the file goes with the next message. */
  function mentionSource(path: string, line: number) {
    view.setOverlay(null);
    view.setFocus("input");
    view.setEditor((e) => ed.insert(e, `${e.value && !/\s$/.test(e.value) ? " " : ""}@${shortPath(path, tab.cwd)}:${line} `));
  }

  // ---- tabs

  const switchTab = (index: number) => {
    if (index === state.active || index < 0 || index >= state.tabs.length) return;
    view.drafts.current.set(tab.id, view.editor);
    const next = state.tabs[index]!;
    view.setEditor(view.drafts.current.get(next.id) ?? ed.emptyEditor);
    dispatch({ type: "set-active", index });
    dispatch({ type: "set-unread", tabId: next.id, unread: false });
    view.setSelectedTool(undefined);
    view.setScroll(0);
    view.setSidebarCursor(0);
    view.setSearch(undefined);
  };

  /**
   * Opens a tab in `raw` (relative to the active tab); returns an error message or undefined.
   * `draft` is what the current tab's input keeps (from `/aba`, the command itself is not a draft).
   */
  const addTab = (raw: string, draft: ed.Editor = view.editor): string | undefined => {
    const dir = resolve(tab.cwd, expandHome(raw.trim() || "."));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return `não é um diretório: ${dir}`;
    const open = state.tabs.findIndex((x) => x.cwd === dir);
    if (open >= 0) {
      switchTab(open);
      view.drafts.current.set(tab.id, draft);
      return undefined;
    }
    view.drafts.current.set(tab.id, draft);
    // A new tab always starts on the default model (config "model"), whatever the current tab uses.
    const created = newTab(dir, state.defaultModel);
    dispatch({ type: "add-tab", tab: created });
    view.setEditor(ed.emptyEditor);
    view.setScroll(0);
    refreshTab(created);
    return undefined;
  };

  const closeTab = (target: Tab = tab) => {
    if (state.tabs.length <= 1) return notice("esta é a única aba aberta");
    stopSession(target.id);
    dispatch({ type: "close-tab", tabId: target.id });
    // The input draft belongs to the active tab; keep it when closing another one.
    if (target.id === tab.id) view.setEditor(ed.emptyEditor);
  };

  const openNewTabPrompt = () =>
    view.setOverlay({ kind: "prompt", purpose: "new-tab", title: "Diretório da nova aba", editor: ed.setText(tab.cwd + "/") });

  // ---- settings

  const setMode = (mode: Tab["mode"]) => {
    if (tab.mode === mode) return;
    if (tab.busy) return notice("espere a resposta terminar antes de trocar o modo");
    stopSession(tab.id);
    dispatch({ type: "set-mode", tabId: tab.id, mode });
  };
  const toggleMode = () => setMode(tab.mode === "agent" ? "chat" : "agent");

  /**
   * Changes the model of the active tab only; other tabs keep theirs. It also becomes the
   * default for directories opened later. Empty = the app default (Sonnet unless changed).
   */
  const setModel = (model: string | undefined) => {
    if (tab.busy) return notice("espere a resposta terminar antes de trocar o modelo");
    const raw = model?.trim();
    if (raw && raw.toLowerCase().replace(/\s+/g, "-") === "deepclaude") {
      return notice("use /modelo deepclaude pro ou /modelo deepclaude flash", "error");
    }
    const next = raw ? normalizeModelId(raw) : state.defaultModel;
    const from = sessionAgent(tab.sessionId);
    const to = acpProviderFor(next)?.agent;
    // Only this tab changes: the default (what new tabs open with) stays put.
    dispatch({ type: "set-model", tabId: tab.id, model: next });
    stopSession(tab.id);
    notice(`modelo desta aba: ${next ? shortModel(next) : "padrão do Claude Code"} (vale a partir da próxima mensagem)`);
    // Claude, Grok and Copilot cannot resume each other's conversations.
    if (tab.sessionId && from !== to) {
      const name = (agent: typeof from) => (agent ? acpProviderFor(agent)!.label : "Claude");
      notice(`o ${name(to)} não continua uma conversa do ${name(from)}: a próxima mensagem começa uma conversa nova com ele, e o histórico acima fica só na tela`);
    }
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

  const setEffort = (effort: string) => {
    if (!EFFORTS.includes(effort)) return notice("use: /esforco low | medium | high", "error");
    dispatch({ type: "set-effort", effort });
    restartIdleSessions();
    notice(`esforço: ${effort}${effort === "low" ? " (econômico)" : ""}`);
  };

  /** The LGPD filter: on/off, or toggle when `on` is undefined. */
  const setRedact = (on: boolean = !state.redact) => {
    dispatch({ type: "set-redact", on });
    notice(
      on
        ? `${I.shield} filtro ligado: segredos, valores do .env e dados pessoais são mascarados; o Claude não lê .env`
        : "filtro desligado: o texto vai como está (cuidado com logs de produção)",
      on ? "info" : "error",
    );
    restartIdleSessions();
  };

  const setTickets = (on: boolean) => {
    dispatch({ type: "set-tickets", on });
    restartIdleSessions();
    notice(on ? `${I.ticket} tickets ligados: o Claude registra as demandas em ${tildePath(ticketsDir())}` : "tickets desligados: o Claude não registra demandas");
  };

  const setPrune = (on: boolean) => {
    dispatch({ type: "set-prune", on });
    restartIdleSessions();
    notice(
      on
        ? `${I.gauge} economia ligada: no modelo free, saídas de ferramentas antigas viram uma linha antes de cada pedido`
        : "economia desligada: o modelo free volta a receber o histórico inteiro",
    );
  };

  const cycleTheme = () => {
    const i = themes.findIndex((x) => x.name === state.theme);
    dispatch({ type: "set-theme", name: themes[(i + 1) % themes.length]!.name });
  };

  return {
    newConversation, openConversation, deleteConversation, clearConversations, undoTurn, mentionSource,
    switchTab, addTab, closeTab, openNewTabPrompt,
    setMode, toggleMode, setModel, setSecret, setEffort, setRedact, setTickets, setPrune, cycleTheme,
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
