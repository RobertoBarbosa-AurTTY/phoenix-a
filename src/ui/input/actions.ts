/**
 * Click actions. Rows put an `action` id on segments ("kind:rest"); a click
 * (or ⏎ on a selected chat row) runs it here.
 *
 *   tab:<i> tabclose:<i> newtab          header tabs
 *   conv:<i> convdel… convclear… search  sidebar conversations
 *   tool:<id> group:<id> msg:<id>        chat rows (msg selects a message; ⏎ again or r replies)
 *   reply:<id> unreply                   quote a message, or clear the quote
 *   undo:<id>
 *   perm:s|S|n|e                         permission buttons
 *   cedit:<what> ce:save|cancel          code editors
 *   logs:… src:<line>:<path>             logs panel, stack-trace links
 *   agent… ticket… flow…                 overlays and flow cards
 *   img:<path>                           open an image from an answer
 *   copy:<id> usage palette theme quit…  misc buttons
 */
import { grokUsage, isGrokModel } from "../../providers/grok.js";
import { acpProviderFor, imageRoots } from "../../providers/index.js";
import { tabModel } from "../../state/reducer.js";
import { deepseekBalance, deepseekPeak, deepseekPeakHoursLocal, deepseekRate, isDeepseekModel } from "../../providers/deepseek.js";
import { usd } from "../chrome.js";
import { openModels, pickModel } from "./models.js";
import { openImage, resolveImage } from "../../lib/imagePreview.js";
import type { TicketStatus } from "../../lib/tickets.js";
import { copyToClipboard } from "../../lib/clipboard.js";
import { replyFromBlock } from "../../lib/reply.js";
import { copyStore } from "../../text/markdown.js";
import type { Ctl } from "../app/controller.js";
import type { Screen } from "../app/screen.js";
import * as ed from "../editor.js";
import { ticketsShown } from "../overlays/index.js";
import { submit } from "./composer.js";

/** Pins a chat message as the quote above the input and moves the cursor there. */
function quoteMessage(ctl: Ctl, blockId: string): void {
  const { core, view } = ctl;
  const block = core.tab.blocks.find((b) => b.id === blockId);
  const reply = block && replyFromBlock(block);
  if (!reply) return core.notice("essa mensagem não tem texto para responder");
  view.setReplyTo((r) => ({ ...r, [core.tab.id]: reply }));
  view.setSelectedTool(`msg:${blockId}`);
  view.setFocus("input");
}

export function runAction(ctl: Ctl, screen: Screen, action: string): void {
  const { core, view, workspace: ws, sessions, agents, tickets, flows, files, logs, code } = ctl;
  const { state, tab, dispatch, notice } = core;
  const { overlay, setOverlay } = view;
  const [kind, ...restParts] = action.split(":");
  const rest = restParts.join(":");
  switch (kind) {
    // ---- header and chrome
    case "tab":
      return ws.switchTab(Number(rest));
    case "tabclose": {
      const target = state.tabs[Number(rest)];
      return target ? ws.closeTab(target) : undefined;
    }
    case "newtab":
      return ws.openNewTabPrompt();
    case "help":
      return setOverlay({ kind: "help" });
    case "mode":
      return ws.toggleMode();
    case "palette":
      if (rest && overlay?.kind === "palette") {
        const item = screen.paletteFiltered[Number(rest)];
        setOverlay(null);
        item?.run();
        return;
      }
      return setOverlay({ kind: "palette", query: "", index: 0 });
    case "sidebar":
      return dispatch({ type: "toggle-sidebar" });
    case "sync":
      return ctl.sync.syncNow();
    case "theme":
      return ws.cycleTheme();
    case "quit":
      return ctl.quit();
    case "focus":
      if (overlay) return;
      return view.setFocus("input");
    case "bottom":
      return view.setScroll(0);

    // ---- sidebar
    case "sidebar-expand":
      return dispatch({ type: "set-sidebar-mini", mini: false });
    case "convdel":
      view.setFocus("sidebar");
      view.setSidebarCursor(Number(rest));
      return view.setConfirmDelete(Number(rest));
    case "convdel-yes":
      return ws.deleteConversation(Number(rest));
    case "convdel-no":
      return view.setConfirmDelete(undefined);
    case "conv":
      if (state.sidebarMini) dispatch({ type: "set-sidebar-mini", mini: false });
      view.setConfirmDelete(undefined);
      view.setFocus("sidebar");
      view.setSidebarCursor(Number(rest));
      return void ws.openConversation(Number(rest));
    case "search":
      if (state.sidebarMini) dispatch({ type: "set-sidebar-mini", mini: false });
      view.setFocus("sidebar");
      return view.setSearch("");
    case "convclear":
      view.setFocus("sidebar");
      return view.setConfirmClear(true);
    case "convclear-yes":
      return ws.clearConversations();
    case "convclear-no":
      return view.setConfirmClear(false);

    // ---- chat
    case "tool":
      view.setFocus("chat");
      view.setSelectedTool(action);
      return dispatch({ type: "toggle-tool", tabId: tab.id, toolId: rest });
    case "group":
      view.setFocus("chat");
      view.setSelectedTool(action);
      return view.toggleGroup(action);
    case "msg":
      // First click (or ⏎) selects the message; the next one quotes it.
      view.setFocus("chat");
      if (view.selectedTool === action) return quoteMessage(ctl, rest);
      view.setSelectedTool(action);
      return screen.ensureVisible(action);
    case "reply":
      return quoteMessage(ctl, rest);
    case "unreply":
      return view.clearReply(tab.id);
    case "perm":
      if (!tab.permission) return;
      if (rest === "s") return sessions.answerPermission("allow");
      if (rest === "S") return sessions.answerPermission("always");
      if (rest === "n") return sessions.answerPermission("deny");
      if (rest === "e") return code.startCodeEdit("perm");
      return;
    case "undo":
      return ws.undoTurn(rest);
    case "img": {
      // An image in an answer: open the file full size in a desktop viewer.
      const path = resolveImage(rest, imageRoots(tab.cwd, tab.sessionId));
      if (!path) return notice(`não encontrei a imagem ${rest}`, "error");
      if (!openImage(path)) return notice(`nenhum visualizador de imagens instalado · arquivo: ${path}`, "error");
      return;
    }
    case "copy": {
      const text = copyStore.get(action);
      if (text === undefined) return;
      copyToClipboard(text).then(() => {
        view.setCopied(action);
        setTimeout(() => view.setCopied((c) => (c === action ? undefined : c)), 1500);
      });
      return;
    }

    // ---- input
    case "suggest": {
      const item = screen.suggestions[Number(rest)];
      const token = screen.token;
      if (item && token?.kind === "/") return submit(ctl, ed.setText(item.label));
      if (item && token) {
        view.setEditor(ed.replaceToken(view.editor, token.start, item.label + " "));
        view.setSuggestIndex(0);
        view.setFocus("input");
      }
      return;
    }
    case "rmimg":
      return view.setAttachments((a) => ({ ...a, [tab.id]: (a[tab.id] ?? []).filter((_, i) => i !== Number(rest)) }));

    // ---- code editors
    case "cedit":
      return code.startCodeEdit(rest);
    case "ce":
      // Cancel in the .md editor goes to the agent list, whatever list it came from.
      if (overlay?.kind === "agent-edit") return rest === "save" ? files.saveFile(overlay) : agents.openAgents();
      return rest === "save" ? code.saveCodeEdit() : code.cancelCodeEdit();

    // ---- logs and source links
    case "logs": {
      if (rest === "errors") return logs.toggleErrorsOnly();
      if (rest === "investigate") return logs.investigate();
      if (rest === "clear") return logs.streamRef.current?.clear();
      if (rest === "close") return logs.closeLogs();
      if (rest.startsWith("sel:")) {
        view.setFocus("logs");
        const i = Number(rest.slice(4));
        return logs.setLogsView((v) => ({ ...v, selected: v.selected === i ? undefined : i }));
      }
      return;
    }
    case "src": {
      const line = Number(rest.slice(0, rest.indexOf(":")));
      return setOverlay({ kind: "source", path: rest.slice(rest.indexOf(":") + 1), line });
    }
    case "srcmention":
      return overlay?.kind === "source" ? ws.mentionSource(overlay.path, overlay.line) : undefined;

    // ---- model picker
    case "models":
      return openModels(ctl);
    case "modelpick": {
      if (overlay?.kind !== "models") return;
      const i = Number(rest);
      // First click selects, a click on the selected row uses it.
      if (i !== overlay.index) return setOverlay({ ...overlay, index: i });
      return pickModel(ctl, i);
    }

    // ---- agents
    case "agents":
      return agents.openAgents();
    case "agentpick": {
      if (overlay?.kind !== "agents") return;
      const i = Number(rest);
      // First click selects, a click on the selected row uses it.
      if (i !== overlay.index) return setOverlay({ ...overlay, index: i });
      setOverlay(null);
      return agents.setAgent(i ? agents.agents[i - 1]?.id : undefined);
    }
    case "agentedit": {
      const a = agents.agents[Number(rest) - 1];
      return a ? files.editFile(a.path) : undefined;
    }
    case "agentnew":
      return setOverlay({ kind: "prompt", purpose: "new-agent", title: "Nome do novo agente (ex.: Revisor)", editor: ed.emptyEditor });

    // ---- orchestration
    case "flow": {
      const [verb, id] = [rest.slice(0, rest.indexOf(":")), rest.slice(rest.indexOf(":") + 1)];
      if (verb === "skip") return flows.skipFlow(tab.id, id);
      return void flows.runFlow(tab.id, id);
    }
    case "flowpick": {
      if (overlay?.kind !== "flows") return;
      const i = Number(rest);
      if (i !== overlay.index) return setOverlay({ ...overlay, index: i });
      const f = flows.flows[i];
      if (!f) return;
      if (f.trigger === "sempre" || !f.steps.length) return files.editFile(f.path, "flows");
      setOverlay(null);
      return flows.runFlowNow(f);
    }
    case "flowrun": {
      const f = flows.flows[Number(rest)];
      setOverlay(null);
      return f ? flows.runFlowNow(f) : undefined;
    }
    case "flowedit": {
      const f = flows.flows[Number(rest)];
      return f ? files.editFile(f.path, "flows") : undefined;
    }
    case "flownew":
      return setOverlay({ kind: "prompt", purpose: "new-flow", title: "Nome da orquestração (ex.: Entrega)", editor: ed.emptyEditor });

    // ---- tickets
    case "tickets":
      return tickets.openTickets();
    case "ticketopen": {
      const x = tickets.allTickets.find((y) => y.id === Number(rest));
      if (!x) return;
      const all = x.status !== "pendente";
      return setOverlay({ kind: "tickets", index: Math.max(0, ticketsShown(tickets, all).indexOf(x)), all });
    }
    case "ticketfilter":
      return overlay?.kind === "tickets" ? setOverlay({ ...overlay, all: rest === "1", index: 0 }) : undefined;
    case "ticketpick":
      return overlay?.kind === "tickets" ? setOverlay({ ...overlay, index: Number(rest) }) : undefined;
    case "ticketset":
    case "ticketedit": {
      if (overlay?.kind !== "tickets") return;
      const x = ticketsShown(tickets, overlay.all)[overlay.index];
      if (!x) return;
      return kind === "ticketedit" ? files.editFile(x.path, "tickets") : tickets.askTicketResult(x, rest as TicketStatus);
    }

    // ---- plan usage (status bar)
    case "usage": {
      const model = tabModel(tab, state, agents.activeAgent?.model);
      if (isDeepseekModel(model)) return deepseekReport(ctl, model!);
      if (acpProviderFor(model)?.agent === "copilot") {
        return notice("o Copilot não informa o uso do plano por aqui; veja em github.com/settings/copilot");
      }
      if (isGrokModel(model)) {
        void grokUsage().then((limits) => {
          if (!limits) return notice("o Grok não informou o uso do plano agora", "error");
          dispatch({ type: "set-limits", limits });
          notice(`Grok: ${Math.round(limits.week! * 100)}% da cota semanal usada${limits.weekResets ? `, renova em ${new Date(limits.weekResets * 1000).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` : ""}`);
        });
        return;
      }
      if (tab.busy) return notice("espere a resposta terminar para ver o uso detalhado");
      return sessions.send(tab, "/usage");
    }
  }
}

/** DeepSeek bills per token: balance (asked fresh), this conversation's estimate, current prices and peak hours. */
export function deepseekReport(ctl: Ctl, model: string): void {
  const { tab, dispatch, notice } = ctl.core;
  const { peak, until } = deepseekPeak();
  const r = deepseekRate(model);
  const when = until.toLocaleString("pt-BR", { weekday: "short", hour: "2-digit", minute: "2-digit" });
  void deepseekBalance().then((balance) => {
    if (balance !== undefined) dispatch({ type: "set-deepseek-balance", usd: balance });
    // One notice per line: notices are drawn as a single wrapped line.
    for (const line of [
      `DeepSeek · saldo ${balance === undefined ? "indisponível" : `$${balance.toFixed(2)}`} · esta conversa ≈ ${usd(tab.costUsd ?? 0)}`,
      `${peak ? "pico (preço cheio)" : "fora de pico (metade do preço)"} até ${when} · agora: entrada $${r.miss.toFixed(3)}/M (cache $${r.hit.toFixed(4)}/M) · saída $${r.out.toFixed(2)}/M`,
      `pico: seg–sex ${deepseekPeakHoursLocal()} (fim de semana é sempre fora de pico)`,
    ])
      notice(line);
  });
}
