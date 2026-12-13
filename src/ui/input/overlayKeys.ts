/** Keys while an overlay is open: each overlay owns the keyboard until it closes. */
import { agentId, createAgent } from "../../lib/agents.js";
import { createFlow } from "../../lib/flows.js";
import { clipboardText } from "../../lib/image.js";
import { openTicket } from "../../lib/tickets.js";
import type { Ctl } from "../app/controller.js";
import { codeKey, editKey, normalizeNewlines } from "../app/keys.js";
import type { Screen } from "../app/screen.js";
import type { InkKey, Overlay } from "../app/types.js";
import * as ed from "../editor.js";
import { I } from "../icons.js";
import { ticketsShown } from "../overlays/index.js";

const up = (key: InkKey, input: string) => key.upArrow || input === "k";
const down = (key: InkKey, input: string) => key.downArrow || input === "j";

export function overlayKeys(ctl: Ctl, screen: Screen, o: Overlay, input: string, key: InkKey): void {
  const { view, core, agents, tickets, flows, files } = ctl;
  const { setOverlay } = view;
  const { notice } = core;

  if (o.kind === "agent-edit") {
    if (key.escape) return files.closeFile(o);
    if (key.ctrl && input === "s") return files.saveFile(o);
    if (key.ctrl && input === "v") {
      void clipboardText().then((txt) => {
        if (txt) setOverlay((cur) => (cur?.kind === "agent-edit" ? { ...cur, ce: { ...cur.ce, editor: ed.insert(cur.ce.editor, normalizeNewlines(txt)) } } : cur));
      });
      return;
    }
    const next = codeKey(o.ce.editor, input, key);
    if (next) setOverlay({ ...o, ce: { ...o.ce, editor: next } });
    return;
  }
  if (key.escape) return setOverlay(null);
  if (o.kind === "help") return setOverlay(null);

  if (o.kind === "flows") {
    const list = flows.flows;
    if (up(key, input)) return setOverlay({ ...o, index: Math.max(0, o.index - 1) });
    if (down(key, input)) return setOverlay({ ...o, index: Math.min(list.length - 1, o.index + 1) });
    if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-flow", title: "Nome da orquestração (ex.: Entrega)", editor: ed.emptyEditor });
    const f = list[o.index];
    if (!f) return;
    if (input === "e") return files.editFile(f.path, "flows");
    if (key.return) {
      setOverlay(null);
      return flows.runFlowNow(f);
    }
    return;
  }

  if (o.kind === "tickets") {
    const list = ticketsShown(tickets, o.all);
    const sel = list[o.index];
    if (up(key, input)) return setOverlay({ ...o, index: Math.max(0, o.index - 1) });
    if (down(key, input)) return setOverlay({ ...o, index: Math.min(list.length - 1, o.index + 1) });
    if (key.tab || input === "t") return setOverlay({ ...o, all: !o.all, index: 0 });
    if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-ticket", title: "Título da demanda", editor: ed.emptyEditor });
    if (!sel) return;
    if (key.return || input === "e") return files.editFile(sel.path, "tickets");
    if (input === "f") return tickets.askTicketResult(sel, "finalizado");
    if (input === "c") return tickets.askTicketResult(sel, "cancelado");
    if (input === "p") return tickets.askTicketResult(sel, "pendente");
    return;
  }

  if (o.kind === "agents") {
    const list = agents.agents;
    const count = list.length + 1;
    if (up(key, input)) return setOverlay({ ...o, index: Math.max(0, o.index - 1) });
    if (down(key, input)) return setOverlay({ ...o, index: Math.min(count - 1, o.index + 1) });
    if (key.return) {
      setOverlay(null);
      return agents.setAgent(o.index ? list[o.index - 1]?.id : undefined);
    }
    if (input === "e") {
      const a = list[o.index - 1];
      return a ? files.editFile(a.path) : notice("o agente padrão não tem arquivo; crie um com n");
    }
    if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-agent", title: "Nome do novo agente (ex.: Revisor)", editor: ed.emptyEditor });
    if (key.ctrl && input === "g") return setOverlay(null);
    return;
  }

  if (o.kind === "source") {
    if (input === "@" || key.return) return ctl.workspace.mentionSource(o.path, o.line);
    return;
  }

  if (o.kind === "palette") {
    const list = screen.paletteFiltered;
    if (key.upArrow) return setOverlay({ ...o, index: Math.max(0, o.index - 1) });
    if (key.downArrow) return setOverlay({ ...o, index: Math.min(list.length - 1, o.index + 1) });
    if (key.return) {
      const action = list[o.index];
      setOverlay(null);
      action?.run();
      return;
    }
    if (key.backspace || key.delete) return setOverlay({ ...o, query: o.query.slice(0, -1), index: 0 });
    if (key.ctrl && input === "k") return setOverlay(null);
    if (input && !key.ctrl && !key.meta) setOverlay({ ...o, query: o.query + input, index: 0 });
    return;
  }

  // prompt
  if (key.return) return submitPrompt(ctl, o);
  const next = editKey(o.editor, input, key, false);
  if (next) setOverlay({ ...o, editor: next, error: undefined });
}

/** ⏎ in a one-line prompt: what happens depends on what it was asking for. */
function submitPrompt(ctl: Ctl, o: Extract<Overlay, { kind: "prompt" }>): void {
  const { view, core, workspace: ws, agents, tickets, flows, files } = ctl;
  const { setOverlay } = view;
  const value = o.editor.value;
  switch (o.purpose) {
    case "new-tab": {
      const err = ws.addTab(value);
      if (err) return setOverlay({ ...o, error: err });
      break;
    }
    case "secret":
      ws.setSecret(o.name!, value);
      break;
    case "new-flow": {
      const name = value.trim();
      const id = agentId(name);
      if (!id) return setOverlay({ ...o, error: "use letras ou números no nome" });
      const path = createFlow(id, name);
      flows.reloadFlows();
      return files.editFile(path, "flows");
    }
    case "new-ticket": {
      const title = value.trim();
      if (!title) return setOverlay({ ...o, error: "dê um título à demanda" });
      const created = openTicket(title, "", tickets.project);
      tickets.reloadTickets();
      core.notice(`${I.ticket} ticket #${created.id} aberto: ${created.title}`);
      return tickets.openTickets();
    }
    case "ticket-result": {
      const target = tickets.allTickets.find((x) => x.id === o.ticket);
      if (target) tickets.setTicketStatus(target, o.status!, value.trim() || undefined);
      return tickets.openTickets();
    }
    case "new-agent": {
      const name = value.trim();
      if (!agentId(name)) return setOverlay({ ...o, error: "use letras ou números no nome" });
      const path = createAgent(name);
      agents.reloadAgents();
      return files.editFile(path);
    }
    case "model":
      ws.setModel(value.trim() || undefined);
      break;
  }
  setOverlay(null);
}
