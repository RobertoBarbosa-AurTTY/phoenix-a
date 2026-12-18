/** Keys while an overlay is open: each overlay owns the keyboard until it closes. */
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { checkDeepseekKey, deepseekKeyPath, isDeepseekModel, saveDeepseekKey } from "../../providers/deepseek.js";
import { tabModel } from "../../state/reducer.js";
import { checkSandbaseKey, isFreeModel, sandbaseKeyPath, saveSandbaseKey } from "../../providers/sandbase.js";
import { MODEL_CHOICES } from "../../providers/models.js";
import { pickModel } from "./models.js";
import { tildePath } from "../../lib/system.js";
import { agentId, createAgent } from "../../lib/agents.js";
import { createFlow } from "../../lib/flows.js";
import { clipboardText } from "../../lib/image.js";
import { fixText, createNote, listNotes } from "../../lib/notes.js";
import { pushTicketNow } from "../../lib/sync.js";
import { openTicket } from "../../lib/tickets.js";
import type { Ctl } from "../app/controller.js";
import { codeKey, editKey, normalizeNewlines } from "../app/keys.js";
import type { Screen } from "../app/screen.js";
import type { InkKey, Overlay } from "../app/types.js";
import * as ed from "../editor.js";
import { I } from "../icons.js";
import { historyMaxScroll, historyRoom } from "../overlays/history.js";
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
  if (o.kind === "note-edit") {
    const path = o.path;
    if (key.escape) {
      if (o.ce.editor.value !== o.ce.original) {
        try {
          writeFileSync(path, o.ce.editor.value);
        } catch (err) {
          return setOverlay({ ...o, error: `couldn't save: ${(err as Error).message}` });
        }
      }
      const list = listNotes();
      return setOverlay({ kind: "notes", index: Math.max(0, list.findIndex((n) => n.path === path)), list });
    }
    if (key.ctrl && input === "s") {
      try {
        writeFileSync(path, o.ce.editor.value);
      } catch (err) {
        return setOverlay({ ...o, error: `couldn't save: ${(err as Error).message}` });
      }
      setOverlay({ ...o, ce: { ...o.ce, original: o.ce.editor.value }, error: undefined });
      return;
    }
    if (key.ctrl && input === "r") {
      if (o.busy) return;
      const text = o.ce.editor.value;
      setOverlay({ ...o, busy: true, error: undefined });
      const same = (cur: Overlay | null) => (cur?.kind === "note-edit" && cur.path === path ? cur : undefined);
      void fixText(text).then(
        (fixed) =>
          setOverlay((cur) => {
            const c = same(cur);
            if (!c) return cur;
            return { ...c, busy: false, before: c.ce.editor.value, error: undefined, ce: { ...c.ce, editor: { value: fixed, cursor: 0 } } };
          }),
        (err) =>
          setOverlay((cur) => {
            const c = same(cur);
            if (!c) return cur;
            return { ...c, busy: false, error: (err as Error).message || "fix failed" };
          }),
      );
      return;
    }
    if (key.ctrl && input === "z") {
      if (o.before === undefined) return;
      return setOverlay({ ...o, before: undefined, error: undefined, ce: { ...o.ce, editor: { value: o.before, cursor: 0 } } });
    }
    if (key.ctrl && input === "v") {
      void clipboardText().then((txt) => {
        if (txt)
          setOverlay((cur) =>
            cur?.kind === "note-edit" && cur.path === path ? { ...cur, ce: { ...cur.ce, editor: ed.insert(cur.ce.editor, normalizeNewlines(txt)) } } : cur,
          );
      });
      return;
    }
    const next = codeKey(o.ce.editor, input, key);
    if (next) setOverlay({ ...o, ce: { ...o.ce, editor: next }, error: undefined });
    return;
  }
  if (o.kind === "notes") {
    if (key.escape || (key.ctrl && input === "p")) return setOverlay(null);
    if (up(key, input)) return setOverlay({ ...o, index: Math.max(0, o.index - 1) });
    if (down(key, input)) return setOverlay({ ...o, index: Math.max(0, Math.min(o.list.length - 1, o.index + 1)) });
    if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-note", title: "Note title", editor: ed.emptyEditor });
    const sel = o.list[o.index];
    if (!sel) return;
    if (key.return) return openNote(ctl, sel.path);
    return;
  }
  if (o.kind === "restart") return;
  if (key.escape) return setOverlay(null);
  if (o.kind === "history") {
    const max = historyMaxScroll(o.data, screen.chatH);
    const page = historyRoom(o.data, screen.chatH) - 1;
    const step = key.upArrow ? 1 : key.downArrow ? -1 : key.pageUp ? page : key.pageDown ? -page : key.home ? max : key.end ? -max : 0;
    if (!step) return setOverlay(null);
    return setOverlay({ ...o, scroll: Math.max(0, Math.min(max, o.scroll + step)) });
  }
  if (o.kind === "help" || o.kind === "dashboard" || o.kind === "usage") return setOverlay(null);

  if (o.kind === "flows") {
    const list = flows.flows;
    if (up(key, input)) return setOverlay({ ...o, index: Math.max(0, o.index - 1) });
    if (down(key, input)) return setOverlay({ ...o, index: Math.min(list.length - 1, o.index + 1) });
    if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-flow", title: "Flow name (e.g. Delivery)", editor: ed.emptyEditor });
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
    if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-ticket", title: "Ticket title", editor: ed.emptyEditor });
    if (!sel) return;
    if (key.return || input === "e") return files.editFile(sel.path, "tickets");
    if (input === "d") return tickets.askTicketResult(sel, "done");
    if (input === "c") return tickets.askTicketResult(sel, "cancelled");
    if (input === "r") return tickets.askTicketResult(sel, "open");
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
      return a ? files.editFile(a.path) : notice("the default agent has no file; create one with n");
    }
    if (input === "n") return setOverlay({ kind: "prompt", purpose: "new-agent", title: "New agent name (e.g. Reviewer)", editor: ed.emptyEditor });
    if (key.ctrl && input === "g") return setOverlay(null);
    return;
  }

  if (o.kind === "models") {
    const count = MODEL_CHOICES.length + 1;
    if (up(key, input)) return setOverlay({ ...o, index: Math.max(0, o.index - 1) });
    if (down(key, input)) return setOverlay({ ...o, index: Math.min(count - 1, o.index + 1) });
    if (key.return) return pickModel(ctl, o.index);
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
  // ctrl+v pastes into the prompt (e.g. an API key); one line only.
  if (key.ctrl && input === "v") {
    void clipboardText().then((text) => {
      const clean = text.replace(/[\r\n]/g, "").trim();
      if (clean) setOverlay((cur) => (cur?.kind === "prompt" ? { ...cur, editor: ed.insert(cur.editor, clean), error: undefined } : cur));
    });
    return;
  }
  const next = editKey(o.editor, input, key, false);
  if (next) setOverlay({ ...o, editor: next, error: undefined });
}

/** A note open in the editor overlay. */
function noteEditor(path: string, text: string): Extract<Overlay, { kind: "note-edit" }> {
  const name = basename(path);
  return {
    kind: "note-edit",
    path,
    title: name.replace(/\.md$/i, ""),
    ce: { editor: { value: text, cursor: 0 }, lang: "md", label: name, original: text },
  };
}

/** Reads the note and opens it in the editor; a read error becomes a chat notice. */
function openNote(ctl: Ctl, path: string): void {
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return ctl.core.notice(`couldn't read ${path}`, "error");
  }
  ctl.view.setOverlay(noteEditor(path, text));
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
    case "deepseek-key": {
      if (!value.trim()) return setOverlay({ ...o, error: "paste the key (starts with sk-)" });
      setOverlay({ ...o, error: "checking the key…" });
      void checkDeepseekKey(value).then((error) => {
        if (error) return setOverlay((cur) => (cur?.kind === "prompt" && cur.purpose === "deepseek-key" ? { ...cur, error } : cur));
        setOverlay(null);
        saveDeepseekKey(value);
        // DeepSeek sessions started with the old key keep using it: they restart (resuming) on the next message.
        for (const t of core.state.tabs) if (isDeepseekModel(tabModel(t, core.state))) ctl.sessions.stopSession(t.id);
        core.notice(`DeepSeek key saved to ${tildePath(deepseekKeyPath())} (only you can read it)`);
        // Opened from the model picker: switch to the chosen DeepSeek model right away.
        if (o.name) ws.setModel(o.name);
        else core.notice("use /deepclaude pro or /deepclaude flash in this tab");
      });
      return;
    }
    case "sandbase-key": {
      if (!value.trim()) return setOverlay({ ...o, error: "paste the SandBase key" });
      setOverlay({ ...o, error: "checking the key…" });
      void checkSandbaseKey(value).then((error) => {
        if (error) return setOverlay((cur) => (cur?.kind === "prompt" && cur.purpose === "sandbase-key" ? { ...cur, error } : cur));
        setOverlay(null);
        saveSandbaseKey(value);
        // Free sessions started with the old key keep using it: they restart (resuming) on the next message.
        for (const t of core.state.tabs) if (isFreeModel(tabModel(t, core.state))) ctl.sessions.stopSession(t.id);
        core.notice(`SandBase key saved to ${tildePath(sandbaseKeyPath())} (only you can read it)`);
        if (o.name) ws.setModel(o.name);
        else core.notice("pick DeepSeek Free in /model to use it in this tab");
      });
      return;
    }
    case "new-flow": {
      const name = value.trim();
      const id = agentId(name);
      if (!id) return setOverlay({ ...o, error: "use letters or numbers in the name" });
      const path = createFlow(id, name);
      flows.reloadFlows();
      return files.editFile(path, "flows");
    }
    case "new-ticket": {
      const title = value.trim();
      if (!title) return setOverlay({ ...o, error: "give the ticket a title" });
      const created = openTicket(title, "", tickets.project);
      void pushTicketNow(created).catch(() => {});
      tickets.reloadTickets();
      core.notice(`${I.ticket} ticket #${created.id} opened: ${created.title}`);
      return tickets.openTickets();
    }
    case "new-note": {
      let path: string;
      try {
        path = createNote(value);
      } catch (err) {
        return setOverlay({ ...o, error: (err as Error).message });
      }
      return openNote(ctl, path);
    }
    case "ticket-result": {
      const target = tickets.allTickets.find((x) => x.id === o.ticket);
      if (target) tickets.setTicketStatus(target, o.status!, value.trim() || undefined);
      return tickets.openTickets();
    }
    case "new-agent": {
      const name = value.trim();
      if (!agentId(name)) return setOverlay({ ...o, error: "use letters or numbers in the name" });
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
