/**
 * Phoenix A's own slash commands (`/new`, `/model`, `/logs`…). Returns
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
import { deepseekReport, openUsage } from "./actions.js";
import { isDeepseekModel } from "../../providers/deepseek.js";
import { tabModel } from "../../state/reducer.js";
import { isWorkProject, setWorkProject } from "../../lib/workProjects.js";

export function runCommand(ctl: Ctl, name: string, arg: string): boolean {
  const { core, view, workspace: ws, agents, flows, tickets, logs } = ctl;
  const { tab, state, dispatch, notice } = core;
  const onOff = (fallback: boolean | undefined) => (arg === "on" ? true : arg === "off" ? false : fallback);
  switch (name) {
    case "req":
      runRequest(ctl, arg);
      return true;
    case "spending":
      showUsage(ctl, arg);
      return true;
    case "trace":
      showTrace(ctl, arg);
      return true;
    case "sync":
      ctl.sync.syncCommand(arg);
      return true;
    case "new":
    case "clear":
      ws.newConversation();
      return true;
    case "chat":
      ws.setMode("chat");
      return true;
    case "agent":
      ws.setMode("agent");
      return true;
    case "agents":
      if (arg) agents.setAgent(arg === "default" ? undefined : arg);
      else agents.openAgents();
      return true;
    case "flows": {
      if (!arg) {
        flows.openFlows();
        return true;
      }
      const f = loadFlows(tab.cwd).find((x) => x.id === arg || x.name.toLowerCase() === arg.toLowerCase());
      if (f) flows.runFlowNow(f);
      else notice(`flow "${arg}" not found · /flows lists the available ones`, "error");
      return true;
    }
    case "tickets":
      if (arg === "on" || arg === "off") ws.setTickets(arg === "on");
      else tickets.openTickets(arg === "all");
      return true;
    case "economy":
      ws.setPrune(onOff(!state.prune)!);
      return true;
    case "model":
      if (arg) ws.setModel(arg);
      else openModels(ctl);
      return true;
    case "deepclaude": {
      const tier = arg.toLowerCase();
      if (tier === "pro" || tier === "flash") ws.setModel(`deepclaude ${tier}`);
      else notice("use /deepclaude pro or /deepclaude flash", "error");
      return true;
    }
    case "balance":
    case "cost":
    case "usage": {
      // DeepSeek bills per token: Claude Code's /cost would price it as Claude.
      const model = tabModel(tab, state, agents.activeAgent?.model);
      if (isDeepseekModel(model)) deepseekReport(ctl, model!);
      // /usage opens as a popup, out of the conversation; /cost and /balance go on as before.
      else if (name === "usage") openUsage(ctl);
      else return false;
      return true;
    }
    case "deepseek":
      view.setOverlay({ kind: "prompt", purpose: "deepseek-key", title: "DeepSeek API key (stays on this computer, out of the chat)", editor: ed.emptyEditor });
      return true;
    case "sandbase":
      view.setOverlay({ kind: "prompt", purpose: "sandbase-key", title: "SandBase API key (stays on this computer, out of the chat)", editor: ed.emptyEditor });
      return true;
    case "secret":
      if (tab.busy) notice("wait for the answer to finish before entering the secret");
      else if (!/^[A-Za-z_]\w*$/.test(arg)) notice("usage: /secret NAME (letters, digits and _)", "error");
      else view.setOverlay({ kind: "prompt", purpose: "secret", name: arg, title: `Value of $${arg} (never goes through the chat)`, editor: ed.emptyEditor });
      return true;
    case "theme":
      ws.cycleTheme();
      return true;
    case "effort":
      ws.setEffort(arg || nextEffort(state.effort));
      return true;
    case "details":
      dispatch({ type: "toggle-details" });
      return true;
    case "tab":
      if (arg) {
        const err = ws.addTab(arg, ed.emptyEditor);
        if (err) notice(err, "error");
      } else ws.openNewTabPrompt();
      return true;
    case "close":
      ws.closeTab();
      return true;
    case "logs":
      void logs.openLogs(arg);
      return true;
    case "test":
      logs.openTests(arg);
      return true;
    case "work": {
      const want = onOff(!isWorkProject(tab.cwd))!;
      setWorkProject(tab.cwd, want);
      // Sessions in this folder restart on their next message, with or without delegate_code.
      for (const t of state.tabs) if (t.cwd === tab.cwd || t.cwd.startsWith(tab.cwd + "/")) ctl.sessions.stopSession(t.id);
      notice(want
        ? "work project: code from here does not go to DeepSeek (delegate_code off) · /work off undoes it"
        : "personal project: the orchestrator may delegate code to DeepSeek again");
      return true;
    }
    case "filter":
      ws.setRedact(onOff(undefined));
      return true;
    case "sidebar":
      dispatch({ type: "toggle-sidebar" });
      return true;
    case "help":
      view.setOverlay({ kind: "help" });
      return true;
    case "quit":
    case "exit":
      ctl.quit();
      return true;
  }
  return false;
}
