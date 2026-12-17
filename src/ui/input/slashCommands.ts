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
import { openModels } from "./models.js";
import { showTrace, showUsage } from "./reports.js";
import { runRequest } from "./req.js";
import { deepseekReport } from "./actions.js";
import { isDeepseekModel } from "../../providers/deepseek.js";
import { tabModel } from "../../state/reducer.js";
import { isWorkProject, setWorkProject } from "../../lib/workProjects.js";

export function runCommand(ctl: Ctl, name: string, arg: string): boolean {
  const { core, view, workspace: ws, agents, flows, tickets, logs } = ctl;
  const { tab, state, dispatch, notice } = core;
  switch (name) {
    case "req":
      runRequest(ctl, arg);
      return true;
    case "gastos":
      showUsage(ctl, arg);
      return true;
    case "rastro":
      showTrace(ctl, arg);
      return true;
    case "sync":
    case "sincronizar":
      ctl.sync.syncCommand(arg);
      return true;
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
      else tickets.openTickets(arg === "todos" || arg === "all" || arg === "history" || arg === "histórico");
      return true;
    case "economia":
    case "economy":
      ws.setPrune(arg === "off" || arg === "desligar" ? false : arg === "on" || arg === "ligar" ? true : !state.prune);
      return true;
    case "modelo":
    case "model":
      if (arg) ws.setModel(arg);
      else openModels(ctl);
      return true;
    case "deepclaude": {
      const tier = arg.toLowerCase();
      if (tier === "pro" || tier === "flash") ws.setModel(`deepclaude ${tier}`);
      else notice("use /deepclaude pro ou /deepclaude flash", "error");
      return true;
    }
    case "custo":
    case "cost":
    case "usage": {
      // DeepSeek bills per token: Claude Code's /cost would price it as Claude.
      const model = tabModel(tab, state, agents.activeAgent?.model);
      if (!isDeepseekModel(model)) return false;
      deepseekReport(ctl, model!);
      return true;
    }
    case "deepseek":
      view.setOverlay({ kind: "prompt", purpose: "deepseek-key", title: "Chave de API do DeepSeek (fica só neste computador, fora do chat)", editor: ed.emptyEditor });
      return true;
    case "sandbase":
      view.setOverlay({ kind: "prompt", purpose: "sandbase-key", title: "Chave de API do SandBase (fica só neste computador, fora do chat)", editor: ed.emptyEditor });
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
    case "teste":
    case "testes":
      logs.openTests(arg);
      return true;
    case "trabalho":
    case "work": {
      const want = arg === "on" || arg === "ligar" ? true : arg === "off" || arg === "desligar" ? false : !isWorkProject(tab.cwd);
      setWorkProject(tab.cwd, want);
      // Sessions in this folder restart on their next message, with or without delegar_codigo.
      for (const t of state.tabs) if (t.cwd === tab.cwd || t.cwd.startsWith(tab.cwd + "/")) ctl.sessions.stopSession(t.id);
      notice(want
        ? "projeto do trabalho: o código daqui não vai para o DeepSeek (delegar_codigo desligado) · /trabalho off desfaz"
        : "projeto pessoal: o orquestrador pode delegar código ao DeepSeek de novo");
      return true;
    }
    case "filtro":
    case "filter":
      ws.setRedact(arg === "on" || arg === "ligar" ? true : arg === "off" || arg === "desligar" ? false : undefined);
      return true;
    case "dashboard":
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
