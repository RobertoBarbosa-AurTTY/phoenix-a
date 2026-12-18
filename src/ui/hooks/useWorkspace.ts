/**
 * Tabs, conversations and session settings: open/close/switch tabs, start a
 * new conversation, undo a turn, and the settings
 * that restart idle sessions (mode, model, effort, secrets, filter, tickets).
 * Settings are saved to the config file whenever they change.
 */
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { useEffect } from "react";
import { restoreTurn } from "../../claude/edits.js";
import { readTranscript } from "../../claude/history.js";
import { addSecret } from "../../lib/redact.js";
import { listSessionNotes } from "../../lib/sessionNotes.js";
import { shortPath } from "../../lib/sourceRefs.js";
import { expandHome, saveConfig, shortModel, tildePath } from "../../lib/system.js";
import { ticketsDir } from "../../lib/tickets.js";
import { newTab } from "../../state/reducer.js";
import { normalizeModelId } from "../../providers/deepseek.js";
import { isOrchestrator } from "../../providers/models.js";
import type { Tab } from "../../state/types.js";
import { themes } from "../../theme.js";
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
    if (tab.busy) return notice("wait for the answer to finish (or esc to cancel) before switching conversations");
    stopSession(tab.id);
    dispatch({ type: "new-conversation", tabId: tab.id });
    view.clearReply(tab.id);
    view.clearAside(tab.id);
    view.setSelectedTool(undefined);
    view.setScroll(0);
    view.setFocus("input");
  };

  /**
   * A saved session (Obsidian history): its messages on screen, and the next message continues it.
   * It opens in the tab of its own project folder (created if needed), since --resume only finds it there.
   */
  const openConversation = (sessionId: string) => {
    const cwd = listSessionNotes().find((s) => s.id === sessionId)?.project || tab.cwd;
    const index = state.tabs.findIndex((x) => x.cwd === cwd);
    const target = index >= 0 ? state.tabs[index]! : newTab(cwd, state.defaultModel);
    if (target.busy) return notice("wait for the answer to finish (or esc to cancel) before switching conversations");
    if (sessionId === target.sessionId) return switchTab(index);
    const messages = readTranscript(cwd, sessionId);
    if (!messages.length) return notice("this conversation is no longer saved on this machine");
    if (index >= 0) switchTab(index);
    else {
      if (!existsSync(cwd)) return notice(`the project folder no longer exists: ${cwd}`);
      view.drafts.current.set(tab.id, view.editor);
      dispatch({ type: "add-tab", tab: target });
      view.setEditor(ed.emptyEditor);
      refreshTab(target);
    }
    stopSession(target.id);
    dispatch({ type: "open-conversation", tabId: target.id, sessionId, messages });
    view.clearReply(target.id);
    view.clearAside(target.id);
    view.setSelectedTool(undefined);
    view.setScroll(0);
    view.setFocus("input");
  };

  /** Puts back the files Claude changed in the turn starting at `firstId`, and tells Claude. */
  function undoTurn(firstId: string) {
    if (tab.busy) return notice("wait for the answer to finish before undoing");
    const { restored, skipped, undone } = restoreTurn(tab.blocks, firstId, tab.cwd);
    if (undone.length) {
      dispatch({ type: "undone", tabId: tab.id, toolIds: undone });
      dispatch({
        type: "add-context",
        tabId: tab.id,
        text: `[The user undid your last changes; these files went back to their previous state: ${restored.join(", ")}]`,
      });
      notice(`${I.undo} undone: ${restored.join(", ")}`);
    }
    if (skipped.length) notice(`not undone (the file changed since): ${skipped.join(", ")}`, "error");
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
  };

  /**
   * Opens a tab in `raw` (relative to the active tab); returns an error message or undefined.
   * `draft` is what the current tab's input keeps (from `/tab`, the command itself is not a draft).
   */
  const addTab = (raw: string, draft: ed.Editor = view.editor): string | undefined => {
    const dir = resolve(tab.cwd, expandHome(raw.trim() || "."));
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return `not a directory: ${dir}`;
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
    if (state.tabs.length <= 1) return notice("this is the only open tab");
    stopSession(target.id);
    dispatch({ type: "close-tab", tabId: target.id });
    // The input draft belongs to the active tab; keep it when closing another one.
    if (target.id === tab.id) view.setEditor(ed.emptyEditor);
  };

  const openNewTabPrompt = () =>
    view.setOverlay({ kind: "prompt", purpose: "new-tab", title: "Directory for the new tab", editor: ed.setText(tab.cwd + "/") });

  // ---- settings

  const setMode = (mode: Tab["mode"]) => {
    if (tab.mode === mode) return;
    if (tab.busy) return notice("wait for the answer to finish before switching modes");
    stopSession(tab.id);
    dispatch({ type: "set-mode", tabId: tab.id, mode });
  };
  const toggleMode = () => setMode(tab.mode === "agent" ? "chat" : "agent");

  /**
   * Changes the model of the active tab only; other tabs keep theirs. It also becomes the
   * default for directories opened later. Empty = the app default (Sonnet unless changed).
   */
  const setModel = (model: string | undefined) => {
    if (tab.busy) return notice("wait for the answer to finish before switching models");
    const raw = model?.trim();
    if (raw && raw.toLowerCase().replace(/\s+/g, "-") === "deepclaude") {
      return notice("use /deepclaude pro or /deepclaude flash", "error");
    }
    const next = raw ? normalizeModelId(raw) : state.defaultModel;
    if (!isOrchestrator(next)) return notice("phx only runs on DeepClaude (orchestrator)", "error");
    // Only this tab changes: the default (what new tabs open with) stays put.
    dispatch({ type: "set-model", tabId: tab.id, model: next });
    stopSession(tab.id);
    notice(`model for this tab: ${next ? shortModel(next) : "Claude Code default"} (applies from the next message)`);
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
      text: `[The user provided a secret in the environment variable $${name}. Use $${name} in commands, without printing, reading or showing its value.]`,
    });
    notice(`${I.shield} $${name} available to Claude, without the value going through the chat`);
  };

  const setEffort = (effort: string) => {
    if (!EFFORTS.includes(effort)) return notice("usage: /effort low | medium | high", "error");
    dispatch({ type: "set-effort", effort });
    restartIdleSessions();
    notice(`effort: ${effort}${effort === "low" ? " (economical)" : ""}`);
  };

  /** The LGPD filter: on/off, or toggle when `on` is undefined. */
  const setRedact = (on: boolean = !state.redact) => {
    dispatch({ type: "set-redact", on });
    notice(
      on
        ? `${I.shield} filter on: secrets, .env values and personal data are masked; Claude does not read .env`
        : "filter off: text goes as is (careful with production logs)",
      on ? "info" : "error",
    );
    restartIdleSessions();
  };

  const setTickets = (on: boolean) => {
    dispatch({ type: "set-tickets", on });
    restartIdleSessions();
    notice(on ? `${I.ticket} tickets on: Claude records requests in ${tildePath(ticketsDir())}` : "tickets off: Claude does not record requests");
  };

  const setPrune = (on: boolean) => {
    dispatch({ type: "set-prune", on });
    restartIdleSessions();
    notice(
      on
        ? `${I.gauge} economy on: on the free model, old tool outputs become one line before each request`
        : "economy off: the free model gets the full history again",
    );
  };

  const cycleTheme = () => {
    const i = themes.findIndex((x) => x.name === state.theme);
    dispatch({ type: "set-theme", name: themes[(i + 1) % themes.length]!.name });
  };

  return {
    newConversation, openConversation, undoTurn, mentionSource,
    switchTab, addTab, closeTab, openNewTabPrompt,
    setMode, toggleMode, setModel, setSecret, setEffort, setRedact, setTickets, setPrune, cycleTheme,
  };
}

export type Workspace = ReturnType<typeof useWorkspace>;
