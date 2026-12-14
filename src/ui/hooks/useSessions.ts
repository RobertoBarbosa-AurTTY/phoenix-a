/**
 * The backend side of each tab: one Claude Code or ACP (Grok/Copilot) session
 * per tab, started on the first message and restarted (resuming the same
 * conversation) when settings change.
 *
 * Owns: starting/stopping sessions, sending messages (with the LGPD filter and
 * queued context), the message queue, permission answers, and turning session
 * events into reducer actions plus desktop notifications.
 *
 * Other features react to session events through `listeners` (tickets and
 * orchestration register there), so this hook does not depend on them.
 */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { type MutableRefObject, useCallback, useEffect, useRef } from "react";
import { computeDiff } from "../../claude/diff.js";
import { editedPath, readOrNull } from "../../claude/edits.js";
import { projectDir } from "../../claude/history.js";
import { ClaudeSession, type SessionEvent, type UserContent } from "../../claude/session.js";
import { loadAgents } from "../../lib/agents.js";
import { flowsPrompt, loadFlows } from "../../lib/flows.js";
import { machineName } from "../../lib/sync.js";
import { FREE_DAILY_LIMIT, FREE_TOOL_ROUNDS, FREE_WARN_AT, freeQuota, freeResetLabel, observeTool, subscribeFreeQuota, type ToolBudget } from "../../lib/freeQuota.js";
import { recordUsage } from "../../lib/usage.js";
import type { ImageAttachment } from "../../lib/image.js";
import { notify } from "../../lib/notify.js";
import { redact } from "../../lib/redact.js";
import { asidePrompt, focusBackupPath, hasAsides, restoreFocusFile, snapshotFocus, withAside, withoutAsides } from "../../lib/aside.js";
import { withReply } from "../../lib/reply.js";
import { planRoll } from "../../lib/roll.js";
import { CONCISE_PROMPT, UI_PROMPT, gitBranch, hasClaudeMd, savedToday } from "../../lib/system.js";
import { TICKETS_PROMPT } from "../../lib/tickets.js";
import { grokUsage, isGrokModel } from "../../providers/grok.js";
import { acpProviderFor, newAcpSession, sessionAgent } from "../../providers/index.js";
import { type SessionExtra, tabModel } from "../../state/reducer.js";
import { freeModel, isFreeModel, sandbaseEnv, sandbaseKey } from "../../providers/sandbase.js";
import { deepseekBalance, deepseekCost, deepseekEnv, deepseekKey, deepseekModel, deepseekPeak, isDeepseekModel } from "../../providers/deepseek.js";
import type { ReplyRef, Tab, ToolBlock } from "../../state/types.js";
import type { Session } from "../app/types.js";
import * as ed from "../editor.js";
import { I } from "../icons.js";
import type { AppCore } from "./useAppCore.js";
import type { ViewState } from "./useViewState.js";

/** Hooks other features plug into; called from session events. */
export interface SessionListeners {
  /** A turn or tool finished: tickets may have changed on disk. */
  ticketsChanged: () => void;
  /** The tickets MCP reported something (its tool result text). */
  ticketEvent: (tabId: string, text: string) => void;
  /** A turn ended, successfully or not. */
  turnEnd: (tabId: string, ok: boolean) => void;
}

const debug = (data: unknown) => {
  if (process.env.CTUI_DEBUG) appendFileSync(process.env.CTUI_DEBUG, JSON.stringify(data) + "\n");
};

export function useSessions(core: AppCore, view: ViewState, listeners: MutableRefObject<SessionListeners>) {
  const { dispatch, stateRef, findTab, tab, state } = core;
  const sessions = useRef(new Map<string, Session>());

  /** Reloads what the sidebar shows for a tab: git branch, CLAUDE.md. */
  const refreshTab = useCallback((target: Tab) => {
    gitBranch(target.cwd).then((branch) => dispatch({ type: "set-branch", tabId: target.id, branch }));
    if (hasClaudeMd(target.cwd) && !target.contextFiles.includes("CLAUDE.md")) {
      dispatch({ type: "set-context-files", tabId: target.id, files: ["CLAUDE.md", ...target.contextFiles] });
    }
  }, []);

  /** Tells you, outside the window or tab, that Claude finished or is waiting on you. */
  function attention(target: Tab, event: SessionEvent) {
    const app = stateRef.current;
    const looking = view.windowFocused.current && app.tabs[app.active]?.id === target.id;
    if (event.type === "result" || event.type === "permission") debug({ attention: event.type, looking });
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

  /** The tab's session, starting a new one (resuming its conversation) if none is running. */
  const getSession = (target: Tab): Session => {
    let s = sessions.current.get(target.id);
    if (!s || !s.running) {
      s?.stop();
      const app = stateRef.current;
      // Read the agent file now, so edits saved since the last start apply.
      const agent = app.agent ? loadAgents(target.cwd).find((a) => a.id === app.agent) : undefined;
      const model = tabModel(target, app, agent?.model);
      const acp = acpProviderFor(model);
      const dsKey = isDeepseekModel(model) ? deepseekKey() : undefined;
      const sbKey = isFreeModel(model) ? sandbaseKey() : undefined;
      const session = acp
        ? newAcpSession(acp, { cwd: target.cwd, model, resume: target.sessionId, effort: agent?.effort ?? app.effort })
        : new ClaudeSession({
            cwd: target.cwd,
            // A Grok or Copilot conversation id means nothing to Claude: it starts its own.
            resume: sessionAgent(target.sessionId) ? undefined : target.sessionId,
            model: isDeepseekModel(model) ? deepseekModel(model!) : isFreeModel(model) ? freeModel(model!) : model,
            env: isDeepseekModel(model) && dsKey ? deepseekEnv(model!, dsKey) : isFreeModel(model) && sbKey ? sandbaseEnv(model!, sbKey, app.prune) : undefined,
            effort: agent?.effort ?? app.effort,
            chatMode: target.mode === "chat",
            appendSystemPrompt: [
              agent ? `${UI_PROMPT}\n\n${agent.prompt}` : CONCISE_PROMPT,
              app.tickets ? TICKETS_PROMPT : "",
              // Claude Code's own prompt says the model is Claude; under DeepSeek that is not true.
              isDeepseekModel(model) || isFreeModel(model)
                ? `The model answering here is ${isFreeModel(model) ? `${freeModel(model!)} (through SandBase)` : `DeepSeek ${deepseekModel(model!)}`}, not Claude. If asked who or what you are, say so.`
                : "",
              isFreeModel(model) ? "Subagents are off on this model: do not call Agent or Task. Do the work in this session." : "",
              flowsPrompt(loadFlows(target.cwd), machineName()),
            ].filter(Boolean).join("\n\n"),
            tickets: app.tickets,
            protectSecrets: app.redact,
            noSubagents: isFreeModel(model),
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

  /** Session settings changed: idle sessions restart (resuming) on their next message. */
  const restartIdleSessions = () => {
    for (const x of stateRef.current.tabs) if (!x.busy) stopSession(x.id);
  };

  const stopAll = () => {
    for (const s of sessions.current.values()) s.stop();
  };

  /** Sends a message: queued context first, secrets masked, images as content blocks. */
  /** When each tab's current turn started, for the usage history (/gastos). */
  const turnStart = useRef(new Map<string, number>());
  /** A send that is still preparing (cutting asides out of the file) and has not marked the tab busy yet. */
  const inflight = useRef(new Set<string>());
  /** Throwaway ACP session for an aside. The tab's real session never sees that question. */
  const asideRun = useRef<{ tabId: string; session: Session } | undefined>(undefined);
  /** Tool rounds already spent in the current free-agent message. */
  const toolRounds = useRef(new Map<string, ToolBudget>());

  /** The daily cap is spent: say when it resets and do not start another request. */
  const freeBlocked = (target: Tab): boolean => {
    if (!isFreeModel(tabModel(target, stateRef.current)) || freeQuota().used < FREE_DAILY_LIMIT) return false;
    core.notice(`limite diário do free esgotado (${FREE_DAILY_LIMIT}/${FREE_DAILY_LIMIT}). Zera às ${freeResetLabel()}.`, "error", target.id);
    return true;
  };

  const send = (target: Tab, text: string, images: ImageAttachment[] = [], reply?: ReplyRef, aside = false) => {
    if (isDeepseekModel(tabModel(target, stateRef.current)) && !deepseekKey()) {
      core.notice("o DeepSeek precisa da sua chave de API: /deepseek abre um popup para informá-la (não passa pelo chat)", "error", target.id);
      return;
    }
    if (isFreeModel(tabModel(target, stateRef.current)) && !sandbaseKey()) {
      core.notice("o modelo free precisa da chave do SandBase: /sandbase abre um popup para informá-la (não passa pelo chat)", "error", target.id);
      return;
    }
    if (freeBlocked(target)) return;
    if (inflight.current.has(target.id)) {
      dispatch({ type: "queue", tabId: target.id, item: { text, images, reply, aside } });
      return;
    }
    inflight.current.add(target.id);
    void deliver(target, text, images, reply, aside)
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        core.notice(`não consegui preparar a mensagem: ${message}`, "error", target.id);
      })
      .finally(() => inflight.current.delete(target.id));
  };

  /**
   * An in-context message first removes every aside from the screen and, for a
   * Claude session, from the JSONL, then sends. An aside on Claude is sent on
   * the live session after the file is copied. An aside on Grok or Copilot goes
   * to a throwaway session that is shown the conversation.
   */
  async function deliver(target: Tab, text: string, images: ImageAttachment[], reply: ReplyRef | undefined, aside: boolean) {
    if (target.mode === "agent" && isFreeModel(tabModel(target, stateRef.current))) toolRounds.current.set(target.id, { rounds: 0, stopped: false });
    else toolRounds.current.delete(target.id);
    if (isDeepseekModel(tabModel(target, stateRef.current))) warnPeak(target.id);
    let current = target;
    if (!aside && hasAsides(current.blocks)) {
      if (current.permission) {
        dispatch({ type: "queue", tabId: current.id, item: { text, images, reply, aside } });
        return;
      }
      current = await forgetAsides(current);
    }
    const modelNow = tabModel(current, stateRef.current);
    const acp = acpProviderFor(modelNow);
    // An aside must not roll: it is about the session the user already has.
    // The next in-context message, already cleaned, rolls if that session is still too big.
    if (!aside) {
      const roll = planRoll(current, !isFreeModel(modelNow));
      if (roll) {
        stopSession(current.id);
        dispatch({ type: "roll-session", tabId: current.id, brief: roll.brief, notice: roll.notice });
        current = { ...current, sessionId: undefined, pendingContext: [roll.brief, ...current.pendingContext] };
      }
    } else if (!acp && current.sessionId && !sessionAgent(current.sessionId)) {
      await snapshotFocus(join(projectDir(current.cwd), `${current.sessionId}.jsonl`), focusBackupPath(current.sessionId));
    }
    // The quote is an anchor for the model. The bubble keeps the question and the quote apart.
    const asked = withReply(text, reply);
    const body = aside && acp ? asidePrompt(current.blocks, asked) : aside ? withAside(asked) : asked;
    // Pending notes belong to the next in-context message. An aside leaves them queued.
    let full = !aside && current.pendingContext.length ? `${current.pendingContext.join("\n\n")}\n\n${body}` : body;
    if (stateRef.current.redact) {
      const r = redact(full, target.cwd);
      full = r.text;
      if (r.count) core.notice(`${I.shield} ${r.count} dado(s) sensível(is) mascarado(s) antes de enviar · /filtro para desligar`, "info", target.id);
    }
    dispatch({ type: "send", tabId: current.id, text, images: images.length ? images.map((i) => i.thumb) : undefined, reply, aside });
    view.setScroll(0);
    const content: UserContent = images.length
      ? [
          ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mime, data: i.data } })),
          ...(full.trim() ? [{ type: "text" as const, text: full }] : []),
        ]
      : full;
    turnStart.current.set(current.id, Date.now());
    if (aside && acp) {
      askAside(current, content);
      return;
    }
    getSession(current).send(content);
  }

  /** Stops the Claude process, puts the session file back, and drops the aside bubbles. */
  async function forgetAsides(tab: Tab): Promise<Tab> {
    const model = tabModel(tab, stateRef.current);
    const claudeFile = !!tab.sessionId && !sessionAgent(tab.sessionId) && !acpProviderFor(model);
    let keepSession = true;
    if (claudeFile && tab.sessionId) {
      const session = sessions.current.get(tab.id);
      if (session) {
        session.stop();
        sessions.current.delete(tab.id);
        if (session instanceof ClaudeSession) await session.whenStopped();
      }
      keepSession = await restoreFocusFile(join(projectDir(tab.cwd), `${tab.sessionId}.jsonl`), focusBackupPath(tab.sessionId));
    } else if (asideRun.current?.tabId === tab.id) {
      asideRun.current.session.stop();
      asideRun.current = undefined;
    }
    dispatch({ type: "drop-asides", tabId: tab.id, keepSession, resetContext: claudeFile });
    return {
      ...tab,
      blocks: withoutAsides(tab.blocks),
      sessionId: keepSession ? tab.sessionId : undefined,
      contextUsed: claudeFile ? 0 : tab.contextUsed,
    };
  }

  /** Asks Grok or Copilot on a session that is thrown away. Events still draw in this tab. */
  function askAside(tab: Tab, content: UserContent) {
    const model = tabModel(tab, stateRef.current);
    const provider = acpProviderFor(model);
    if (!provider) return;
    const temp = newAcpSession(provider, { cwd: tab.cwd, model, resume: undefined, effort: stateRef.current.effort });
    asideRun.current = { tabId: tab.id, session: temp };
    temp.subscribe((event) => {
      // The throwaway session's size says nothing about the tab's real one.
      if (event.type === "init" || event.type === "context") return;
      // A result must not replace the tab's real session id with the throwaway one.
      const shown = event.type === "result" ? { ...event, sessionId: "" } : event;
      onEvent(tab.id, temp, shown);
      if (event.type === "result" || event.type === "exit") {
        if (asideRun.current?.session === temp) asideRun.current = undefined;
        temp.stop();
      }
    });
    temp.send(content);
  }

  /** Sends the next queued message of an idle tab. */
  function flushQueue(tabId: string) {
    const target = findTab(tabId);
    if (!target || target.busy || target.queue.length === 0) return;
    if (freeBlocked(target)) return;
    const [next] = target.queue;
    dispatch({ type: "dequeue", tabId });
    send(target, next!.text, next!.images, next!.reply, next!.aside);
  }

  /** Stops the running turn of a tab (esc / ctrl+c). An aside on Grok or Copilot is its own process. */
  const interrupt = (tabId: string) => {
    if (asideRun.current?.tabId === tabId) asideRun.current.session.interrupt();
    else sessions.current.get(tabId)?.interrupt();
  };

  /** Answers the active tab's permission request; `updatedInput` carries your edits. */
  const answerPermission = (choice: "allow" | "always" | "deny", updatedInput?: Record<string, unknown>) => {
    const p = tab.permission;
    const s = (asideRun.current?.tabId === tab.id ? asideRun.current.session : undefined) ?? sessions.current.get(tab.id);
    if (!p || !s) return;
    if (choice === "deny") {
      s.respond(p.requestId, { behavior: "deny", message: "O usuário recusou esta ação." });
      dispatch({ type: "permission-done", tabId: tab.id, allowed: false });
    } else {
      s.respond(p.requestId, { behavior: "allow", updatedInput: updatedInput ?? p.input });
      dispatch({ type: "permission-done", tabId: tab.id, allowed: true, always: choice === "always" ? p.toolName : undefined });
    }
    view.setEditor(view.drafts.current.get(`${tab.id}:before-edit`) ?? ed.emptyEditor);
  };

  // Session callbacks are subscribed once per session; they reach the current
  // render's functions through this ref instead of closing over stale ones.
  // ---- DeepSeek: paid per use, so its balance and peak hours are watched.
  const peakWarned = useRef(0);
  /** Once per peak window, a note that each message costs double until it ends. */
  const warnPeak = (tabId: string) => {
    const { peak, until } = deepseekPeak();
    if (!peak || peakWarned.current === until.getTime()) return;
    peakWarned.current = until.getTime();
    const end = until.toLocaleString("pt-BR", { weekday: "short", hour: "2-digit", minute: "2-digit" });
    core.notice(`horário de pico do DeepSeek: o preço está em dobro até ${end}`, "info", tabId);
  };
  const lowWarned = useRef(false);
  /** Asks DeepSeek for the balance; warns once when it drops under $0.50. */
  const refreshBalance = () => {
    void deepseekBalance().then((usd) => {
      if (usd === undefined) return;
      dispatch({ type: "set-deepseek-balance", usd });
      if (usd < 0.5 && !lowWarned.current) {
        lowWarned.current = true;
        core.notice(`saldo do DeepSeek baixo: $${usd.toFixed(2)}. Recarregue em platform.deepseek.com/top_up`, "error");
      }
    });
  };

  const latest = useRef({ attention, send, flushQueue, refreshTab, refreshBalance, notice: core.notice });
  latest.current = { attention, send, flushQueue, refreshTab, refreshBalance, notice: core.notice };

  const onEvent = useCallback((tabId: string, session: Session, event: SessionEvent) => {
    const current = findTab(tabId);
    if (!current) return;
    const { attention, refreshTab, notice } = latest.current;
    if (event.type === "result" || event.type === "tool-result") listeners.current.ticketsChanged();

    const budget = toolRounds.current.get(tabId);
    if (budget?.stopped && event.type === "permission") {
      session.respond(event.requestId, { behavior: "deny", message: `Limite de ${FREE_TOOL_ROUNDS} voltas de ferramenta nesta mensagem.` });
      dispatch({ type: "permission-done", tabId, allowed: false });
      return;
    }
    if (budget && event.type === "tool-start") {
      const next = observeTool(budget, event.messageId || event.id);
      const justStopped = next.stopped && !budget.stopped;
      toolRounds.current.set(tabId, next);
      if (justStopped) {
        session.interrupt();
        notice(`free: ${FREE_TOOL_ROUNDS} voltas de ferramenta nesta mensagem. O que já foi feito ficou no chat; mande outra para continuar.`, "info", tabId);
      }
    }

    if (event.type === "permission" && current.alwaysAllow.includes(event.toolName)) {
      session.respond(event.requestId, { behavior: "allow", updatedInput: event.input });
      return;
    }
    attention(current, event);
    // Snapshots and diffs are taken before the edit runs, so the turn can be undone.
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
      if (tool?.name.startsWith("mcp__tickets__")) listeners.current.ticketEvent(tabId, event.text);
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

    if (event.type === "result" && event.turnTokens && isDeepseekModel(tabModel(current, stateRef.current))) {
      dispatch({ type: "add-cost", tabId, usd: deepseekCost(event.turnTokens) });
      latest.current.refreshBalance();
    }
    if (event.type === "result") {
      logUsage(current, event);
      refreshTab(current);
      listeners.current.turnEnd(tabId, !event.isError);
      setTimeout(() => latest.current.flushQueue(tabId), 0);
    }
    if (event.type === "exit" && event.error) listeners.current.turnEnd(tabId, false);
    if (event.type === "exit" && sessions.current.get(tabId) === session && !session.running) {
      sessions.current.delete(tabId);
      setTimeout(() => latest.current.flushQueue(tabId), 0);
    }
  }, []);

  /** One line in the usage history per answer: model, tokens, price when there is one, time. */
  function logUsage(target: Tab, event: Extract<SessionEvent, { type: "result" }>) {
    const started = turnStart.current.get(target.id);
    turnStart.current.delete(target.id);
    const model = tabModel(target, stateRef.current);
    const provider = isDeepseekModel(model) ? "deepseek" : isFreeModel(model) ? "free" : (acpProviderFor(model)?.agent ?? "claude");
    const per = Object.values(event.turnTokens ?? {});
    const sum = (k: "inputTokens" | "outputTokens" | "cacheReadInputTokens") => per.reduce((n, t) => n + (t[k] ?? 0), 0);
    const tokensIn = per.length ? sum("inputTokens") : (event.usage.input_tokens ?? 0);
    const tokensOut = per.length ? sum("outputTokens") : (event.usage.output_tokens ?? 0);
    const cacheRead = per.length ? sum("cacheReadInputTokens") : (event.usage.cache_read_input_tokens ?? 0);
    recordUsage({
      machine: machineName(),
      project: target.name,
      model: model ?? "claude",
      provider,
      tokens_in: tokensIn,
      tokens_out: tokensOut,
      cache_read: cacheRead,
      cost_usd: provider === "deepseek" && event.turnTokens ? deepseekCost(event.turnTokens) : provider === "free" ? 0 : null,
      duration_ms: started ? Date.now() - started : 0,
      ok: !event.isError,
    });
  }

  // ---- effects

  // Load the sidebar of every tab; stop every backend on unmount.
  useEffect(() => {
    for (const x of stateRef.current.tabs) refreshTab(x);
    const all = sessions.current;
    return () => {
      for (const s of all.values()) s.stop();
      asideRun.current?.session.stop();
    };
  }, [refreshTab]);

  // Tokens saved today by the triagem MCP, for the status bar.
  useEffect(() => {
    savedToday().then((saved) => dispatch({ type: "set-saved", saved }));
  }, []);

  // SandBase free: the proxy counts every model call. The bar follows that number.
  useEffect(() => {
    const show = (used: number) => dispatch({ type: "set-free-used", used });
    show(freeQuota().used);
    return subscribeFreeQuota((q) => {
      show(q.used);
      if (q.used === FREE_WARN_AT) {
        const tabId = stateRef.current.tabs[stateRef.current.active]?.id;
        if (tabId) latest.current.notice(`free: ${q.used} de ${FREE_DAILY_LIMIT} pedidos hoje. Zera às ${freeResetLabel()}.`, "info", tabId);
      }
    });
  }, []);

  // With Grok as the active tab's model, the usage bar shows its weekly pool from the start.
  const activeModel = tabModel(tab, state);
  useEffect(() => {
    if (isGrokModel(activeModel)) grokUsage().then((limits) => limits && dispatch({ type: "set-limits", limits }));
    if (isDeepseekModel(activeModel)) latest.current.refreshBalance();
  }, [activeModel]);

  return { sessions, refreshTab, getSession, stopSession, restartIdleSessions, stopAll, send, flushQueue, interrupt, answerPermission, refreshBalance };
}

export type Sessions = ReturnType<typeof useSessions>;
