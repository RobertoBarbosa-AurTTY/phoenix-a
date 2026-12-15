/**
 * The .md editor overlay shared by agents, tickets and flows: open a file,
 * save it, and return to the list it came from (reloading that list and
 * restarting idle sessions when the file feeds the system prompt).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { loadAgents } from "../../lib/agents.js";
import { loadFlows } from "../../lib/flows.js";
import { pushTicketFile } from "../../lib/sync.js";
import { tildePath } from "../../lib/system.js";
import type { FileEditorBack, FileEditorOverlay } from "../app/types.js";
import { I } from "../icons.js";
import type { Agents } from "./useAgents.js";
import type { AppCore } from "./useAppCore.js";
import type { Flows } from "./useFlows.js";
import type { Sessions } from "./useSessions.js";
import type { Tickets } from "./useTickets.js";
import type { ViewState } from "./useViewState.js";

export function useFileEditor(core: AppCore, view: ViewState, deps: { sessions: Sessions; agents: Agents; tickets: Tickets; flows: Flows }) {
  const { state, tab, notice } = core;
  const { sessions, agents, tickets, flows } = deps;

  /** Opens an agent, ticket or flow note in the editor; esc returns to `back`. */
  const editFile = (path: string, back: FileEditorBack = "agents") => {
    let text = "";
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return notice(`não consegui ler ${path}`, "error");
    }
    view.setOverlay({
      kind: "agent-edit",
      path,
      back,
      ce: { editor: { value: text, cursor: 0 }, lang: "md", label: basename(path), original: text },
    });
  };

  /** Back to the list the editor was opened from, without saving. */
  const closeFile = (o: FileEditorOverlay) =>
    o.back === "tickets" ? tickets.openTickets() : o.back === "flows" ? flows.openFlows() : agents.openAgents();

  const saveFile = (o: FileEditorOverlay) => {
    try {
      writeFileSync(o.path, o.ce.editor.value);
    } catch (err) {
      return notice(`não consegui salvar ${o.path}: ${(err as Error).message}`, "error");
    }
    if (o.back === "flows") {
      flows.reloadFlows();
      // Always-rules and the flow summary live in the system prompt: idle sessions restart.
      sessions.restartIdleSessions();
      notice(`${I.save} ${basename(o.path)} salvo · vale a partir da próxima mensagem`);
      return view.setOverlay({ kind: "flows", index: Math.max(0, loadFlows(tab.cwd).findIndex((f) => f.path === o.path)) });
    }
    if (o.back === "tickets") {
      void pushTicketFile(o.path).catch(() => {});
      tickets.reloadTickets();
      notice(`${I.save} ${basename(o.path)} salvo`);
      return tickets.openTickets();
    }
    agents.reloadAgents();
    const saved = loadAgents(tab.cwd);
    const edited = saved.find((a) => a.path === o.path);
    // The running agent changed: idle sessions pick up the new text on their next message.
    if (edited && edited.id === state.agent) sessions.restartIdleSessions();
    notice(`${I.save} ${tildePath(o.path)} salvo${edited && edited.id === state.agent ? " · vale a partir da próxima mensagem" : ""}`);
    view.setOverlay({ kind: "agents", index: Math.max(0, saved.findIndex((a) => a.path === o.path) + 1) });
  };

  return { editFile, closeFile, saveFile };
}

export type FileEditor = ReturnType<typeof useFileEditor>;
