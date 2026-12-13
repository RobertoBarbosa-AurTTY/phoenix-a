/**
 * Phoenix A's own slash commands (`/nova`, `/modelo`, `/logs`…). Returns
 * false for anything else, which then goes to the backend as a message
 * (Claude Code handles its own `/usage`, `/compact`, skills…).
 *
 * New command: add a case here and an entry in LOCAL_COMMANDS (app/commands.ts).
 */
import { loadFlows } from "../../lib/flows.js";
import { nextEffort } from "../app/commands.js";
import type { Ctl } from "../app/controller.js";
import * as ed from "../editor.js";

export function runCommand(ctl: Ctl, name: string, arg: string): boolean {
  const { core, view, workspace: ws, agents, flows, tickets, logs } = ctl;
  const { tab, state, dispatch, notice } = core;
  switch (name) {
    case "nova":
    case "new":
    case "clear":
      ws.newConversation();
      return true;
    case "chat":
      ws.setMode("chat");
      return true;
    case "agente":
    case "agent":
      ws.setMode("agent");
      return true;
    case "agentes":
    case "agents":
    case "perfil":
      if (arg) agents.setAgent(arg === "padrao" || arg === "padrão" || arg === "default" ? undefined : arg);
      else agents.openAgents();
      return true;
    case "orquestracao":
    case "orquestração":
    case "orq": {
      if (!arg) {
        flows.openFlows();
        return true;
      }
      const f = loadFlows(tab.cwd).find((x) => x.id === arg || x.name.toLowerCase() === arg.toLowerCase());
      if (f) flows.runFlowNow(f);
      else notice(`orquestração "${arg}" não encontrada · /orquestracao lista as disponíveis`, "error");
      return true;
    }
    case "tickets":
    case "ticket":
      if (arg === "on" || arg === "off") ws.setTickets(arg === "on");
      else tickets.openTickets(arg === "todos" || arg === "all");
      return true;
    case "modelo":
    case "model":
      if (arg) ws.setModel(arg);
      else view.setOverlay({ kind: "prompt", purpose: "model", title: "Modelo desta aba (ex.: opus, sonnet, haiku, grok, copilot; vazio = padrão)", editor: ed.emptyEditor });
      return true;
    case "segredo":
    case "secret":
      if (tab.busy) notice("espere a resposta terminar antes de informar o segredo");
      else if (!/^[A-Za-z_]\w*$/.test(arg)) notice("uso: /segredo NOME (letras, números e _)", "error");
      else view.setOverlay({ kind: "prompt", purpose: "secret", name: arg, title: `Valor de $${arg} (não passa pelo chat)`, editor: ed.emptyEditor });
      return true;
    case "tema":
      ws.cycleTheme();
      return true;
    case "esforco":
    case "esforço":
    case "effort":
      ws.setEffort(arg || nextEffort(state.effort));
      return true;
    case "detalhes":
      dispatch({ type: "toggle-details" });
      return true;
    case "aba":
      if (arg) {
        const err = ws.addTab(arg, ed.emptyEditor);
        if (err) notice(err, "error");
      } else ws.openNewTabPrompt();
      return true;
    case "fechar":
      ws.closeTab();
      return true;
    case "logs":
    case "log":
      void logs.openLogs(arg);
      return true;
    case "filtro":
    case "filter":
      ws.setRedact(arg === "on" || arg === "ligar" ? true : arg === "off" || arg === "desligar" ? false : undefined);
      return true;
    case "painel":
      dispatch({ type: "toggle-sidebar" });
      return true;
    case "ajuda":
    case "help":
      view.setOverlay({ kind: "help" });
      return true;
    case "sair":
    case "exit":
    case "quit":
      ctl.quit();
      return true;
  }
  return false;
}
