/**
 * The message input: submitting (`!shell`, `/command` or a message, queued
 * while the tab is busy), ctrl+v paste (image → attachment, text → input) and
 * accepting a completion.
 */
import { clipboardImage, clipboardText } from "../../lib/image.js";
import { runShell } from "../../lib/system.js";
import type { Ctl } from "../app/controller.js";
import { normalizeNewlines } from "../app/keys.js";
import type { Screen } from "../app/screen.js";
import * as ed from "../editor.js";
import { runCommand } from "./slashCommands.js";

export function submit(ctl: Ctl, current: ed.Editor = ctl.view.editor) {
  const { core, view, sessions } = ctl;
  const { tab, dispatch } = core;
  const text = current.value;
  const images = view.attachments[tab.id] ?? [];
  if (!text.trim() && images.length === 0) return;
  view.history.current = [text, ...view.history.current.filter((h) => h !== text)].slice(0, 100);
  view.historyPos.current = -1;
  view.setEditor(ed.emptyEditor);
  view.setDismissed(undefined);

  // `!cmd` runs in the tab's directory and shows the output in the chat.
  if (text.startsWith("!")) {
    const command = text.slice(1).trim();
    if (!command) return;
    const tabId = tab.id;
    runShell(command, tab.cwd).then(({ output, exitCode }) => dispatch({ type: "shell", tabId, command, output, exitCode }));
    view.setScroll(0);
    return;
  }
  if (text.startsWith("/")) {
    const [, name = "", arg = ""] = text.match(/^\/(\S+)\s*([\s\S]*)$/) ?? [];
    if (runCommand(ctl, name, arg.trim())) return;
  }
  const reply = view.replyTo[tab.id];
  const aside = !!view.asideOn[tab.id];
  view.setAttachments((a) => ({ ...a, [tab.id]: [] }));
  if (reply) view.clearReply(tab.id);
  if (tab.busy) {
    dispatch({ type: "queue", tabId: tab.id, item: { text, images, reply, aside } });
    return;
  }
  sessions.send(tab, text, images, reply, aside);
}

/** ctrl+v: an image in the clipboard becomes an attachment; text is pasted as usual. */
export async function pasteFromClipboard(ctl: Ctl) {
  const { view, core } = ctl;
  const tabId = ctl.core.tab.id;
  const image = await clipboardImage();
  if (image) {
    view.setAttachments((a) => ({ ...a, [tabId]: [...(a[tabId] ?? []), image] }));
    view.setFocus("input");
    return;
  }
  const text = normalizeNewlines(await clipboardText());
  if (text) view.setEditor((e) => ed.insert(e, text));
  else core.notice("área de transferência vazia ou indisponível · instale wl-clipboard (Wayland) ou xclip (X11)", "error");
}

/** Replaces the token under the cursor with the highlighted suggestion; false if nothing changed. */
export function acceptSuggestion(ctl: Ctl, screen: Screen): boolean {
  const { view } = ctl;
  const item = screen.suggestions[screen.suggestSel];
  const token = screen.token;
  if (!item || !token) return false;
  const current = view.editor.value.slice(token.start, view.editor.cursor);
  if (current === item.label) return false;
  view.setEditor(ed.replaceToken(view.editor, token.start, item.label + " "));
  view.setSuggestIndex(0);
  return true;
}
