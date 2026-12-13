/**
 * Keys for each pane when no overlay is open: the message input, the chat
 * (tool rows), the sidebar (conversations), the logs panel and the bubble
 * code editor. `cycleFocus` moves between panes with tab.
 */
import { clipboardText } from "../../lib/image.js";
import { shownLines } from "../../view/logsRows.js";
import { sidebarItems } from "../sidebarRows.js";
import type { Ctl } from "../app/controller.js";
import { codeKey, editKey, normalizeNewlines } from "../app/keys.js";
import type { Screen } from "../app/screen.js";
import type { Focus, InkKey } from "../app/types.js";
import * as ed from "../editor.js";
import { acceptSuggestion, submit } from "./composer.js";
import { runAction } from "./actions.js";

/** tab: input → sidebar → chat → logs (skipping panes that are hidden). `extra` skips more. */
export function cycleFocus(ctl: Ctl, screen: Screen, extra = 0) {
  const { view, core, logs } = ctl;
  const order: Focus[] = [
    "input",
    ...(screen.sidebarW && !core.state.sidebarMini ? (["sidebar"] as Focus[]) : []),
    "chat",
    ...(logs.streamRef.current ? (["logs"] as Focus[]) : []),
  ];
  const next = order[(order.indexOf(view.focus) + 1 + extra) % order.length]!;
  view.setFocus(next);
  // Entering the chat selects the last tool, so ↑↓ have somewhere to start.
  if (next === "chat" && !view.selectedTool && screen.toolIds.length) {
    const last = screen.toolIds[screen.toolIds.length - 1]!;
    view.setSelectedTool(last);
    screen.ensureVisible(last);
  }
  if (next !== "sidebar") view.setSearch(undefined);
}

export function sidebarKeys(ctl: Ctl, input: string, key: InkKey) {
  const { view, core, workspace: ws } = ctl;
  const { search, sidebarCursor, setSidebarCursor } = view;
  const items = sidebarItems(core.tab, search);
  if (search !== undefined) {
    if (key.escape) return view.setSearch(undefined);
    if (key.return) return ws.openConversation(sidebarCursor);
    if (key.backspace || key.delete) {
      view.setSearch(search.slice(0, -1));
      return setSidebarCursor(1);
    }
    if (key.upArrow) return setSidebarCursor((c) => Math.max(0, c - 1));
    if (key.downArrow) return setSidebarCursor((c) => Math.min(items.length - 1, c + 1));
    if (input && !key.ctrl && !key.meta) {
      view.setSearch(search + input);
      setSidebarCursor(1);
    }
    return;
  }
  if (view.confirmClear) {
    if (input === "s" || input === "y" || key.return) return ws.clearConversations();
    return view.setConfirmClear(false);
  }
  if (view.confirmDelete !== undefined) {
    if (input === "s" || input === "y" || key.return) return ws.deleteConversation(view.confirmDelete);
    return view.setConfirmDelete(undefined);
  }
  if (input === "d" || key.delete) return sidebarCursor > 0 ? view.setConfirmDelete(sidebarCursor) : undefined;
  if (input === "L") return view.setConfirmClear(true);
  if (key.escape) return view.setFocus("input");
  if (key.upArrow || input === "k") return setSidebarCursor((c) => Math.max(0, c - 1));
  if (key.downArrow || input === "j") return setSidebarCursor((c) => Math.min(items.length - 1, c + 1));
  if (key.return) return ws.openConversation(sidebarCursor);
  if (input === "/") return view.setSearch("");
  if (input === "n") return ws.newConversation();
}

export function chatKeys(ctl: Ctl, screen: Screen, input: string, key: InkKey) {
  const { view } = ctl;
  const { toolIds } = screen;
  const idx = view.selectedTool ? toolIds.indexOf(view.selectedTool) : -1;
  const select = (i: number) => {
    const id = toolIds[i];
    if (!id) return;
    view.setSelectedTool(id);
    screen.ensureVisible(id);
  };
  if (key.escape) return view.setFocus("input");
  if (key.upArrow || input === "k") return select(idx <= 0 ? 0 : idx - 1);
  if (key.downArrow || input === "j") return select(idx < 0 ? toolIds.length - 1 : Math.min(toolIds.length - 1, idx + 1));
  // r quotes the selected message (WhatsApp's reply) and jumps back to the input.
  if ((input === "r" || input === "R") && view.selectedTool?.startsWith("msg:")) return runAction(ctl, screen, `reply:${view.selectedTool.slice(4)}`);
  if (key.return && view.selectedTool) return runAction(ctl, screen, view.selectedTool);
  if (input === " " && view.selectedTool && !view.selectedTool.startsWith("msg:")) return runAction(ctl, screen, view.selectedTool);
  if (key.home || input === "g") return view.setScroll(screen.maxScroll);
  if (key.end || input === "G") return view.setScroll(0);
  // Typing anywhere else in the chat goes to the input.
  if (input && !key.ctrl && !key.meta && input.length === 1 && /[^\s]/.test(input) && !"jkgG".includes(input)) {
    view.setFocus("input");
    view.setEditor((e) => ed.insert(e, input));
  }
}

export function logsKeys(ctl: Ctl, screen: Screen, input: string, key: InkKey) {
  const { view, logs } = ctl;
  const stream = logs.streamRef.current;
  if (!stream) return view.setFocus("input");
  const shown = shownLines(stream, logs.logsView.errorsOnly);
  const pos = logs.logsView.selected !== undefined ? shown.indexOf(logs.logsView.selected) : -1;
  /** Selects the p-th shown line, scrolling the panel to keep it visible. */
  const select = (p: number) => {
    const i = shown[Math.max(0, Math.min(shown.length - 1, p))];
    if (i === undefined) return;
    const fromEnd = shown.length - 1 - shown.indexOf(i);
    const room = screen.logsH - 2;
    logs.setLogsView((v) => ({
      ...v,
      selected: i,
      scroll: fromEnd < v.scroll ? fromEnd : fromEnd > v.scroll + room ? fromEnd - room : v.scroll,
    }));
  };
  if (key.escape) return view.setFocus("input");
  if (key.upArrow || input === "k") return select(pos < 0 ? shown.length - 1 : pos - 1);
  if (key.downArrow || input === "j") return select(pos < 0 ? shown.length - 1 : pos + 1);
  if (key.return || input === "i") return logs.investigate();
  if (input === "e") return logs.toggleErrorsOnly();
  if (input === "c") return stream.clear();
  if (input === "x") return logs.closeLogs();
  if (input === "G" || key.end) return logs.setLogsView((v) => ({ ...v, scroll: 0, selected: undefined }));
}

/** Keys while the bubble code editor is open; returns true when it took the key. */
export function codeEditKeys(ctl: Ctl, input: string, key: InkKey): boolean {
  const { code } = ctl;
  const ce = code.codeEdit;
  if (!ce) return false;
  if (key.escape) return code.cancelCodeEdit(), true;
  if (key.ctrl && input === "s") return code.saveCodeEdit(), true;
  if (key.ctrl && input === "v") {
    void clipboardText().then((txt) => txt && code.setCe((c) => ({ ...c, editor: ed.insert(c.editor, normalizeNewlines(txt)) })));
    return true;
  }
  // Scrolling and quitting still work while editing.
  if (key.pageUp || key.pageDown || (key.ctrl && input === "q")) return false;
  const next = codeKey(ce.editor, input, key);
  if (next) code.setCe((c) => ({ ...c, editor: next }));
  return true;
}

export function inputKeys(ctl: Ctl, screen: Screen, input: string, key: InkKey) {
  const { view, core, sessions } = ctl;
  const { tab } = core;
  const { editor, setEditor } = view;
  const { suggestions, suggestSel, token } = screen;
  if (screen.suggestionOpen) {
    if (key.upArrow) return view.setSuggestIndex(Math.max(0, suggestSel - 1));
    if (key.downArrow) return view.setSuggestIndex(Math.min(suggestions.length - 1, suggestSel + 1));
    if (key.tab) return void acceptSuggestion(ctl, screen);
    if (key.return && !key.shift && !key.meta) {
      // Like Claude Code: Enter on a "/" suggestion runs that command straight away.
      const item = suggestions[suggestSel];
      if (token?.kind === "/" && item) {
        const args = editor.value.slice(editor.cursor).replace(/^\S*/, "");
        return submit(ctl, ed.setText(item.label + args));
      }
      if (acceptSuggestion(ctl, screen)) return;
    }
    if (key.escape && token) return view.setDismissed(`${token.kind}${token.start}`);
  }
  if (key.escape) {
    if (tab.busy) return sessions.interrupt(tab.id);
    if (view.replyTo[tab.id]) return view.clearReply(tab.id);
    if (screen.clampedScroll > 0) return view.setScroll(0);
    return;
  }
  if (key.return && !key.shift && !key.meta) return submit(ctl);
  if ((key.backspace || key.delete) && !editor.value && view.replyTo[tab.id]) return view.clearReply(tab.id);
  if ((key.backspace || key.delete) && !editor.value && (view.attachments[tab.id]?.length ?? 0) > 0) {
    view.setAttachments((a) => ({ ...a, [tab.id]: (a[tab.id] ?? []).slice(0, -1) }));
    return;
  }
  // ↑↓ on a single-line input walk the sent-message history.
  if (!editor.value.includes("\n") && (key.upArrow || key.downArrow)) {
    const h = view.history.current;
    const pos = view.historyPos;
    if (key.upArrow && pos.current < h.length - 1) {
      pos.current++;
      setEditor(ed.setText(h[pos.current]!));
    } else if (key.downArrow && pos.current >= 0) {
      pos.current--;
      setEditor(pos.current < 0 ? ed.emptyEditor : ed.setText(h[pos.current]!));
    }
    return;
  }
  const next = editKey(editor, input, key, true);
  if (next) {
    setEditor(next);
    view.setSuggestIndex(0);
    if (view.dismissed && !ed.activeToken(next)) view.setDismissed(undefined);
  }
}
