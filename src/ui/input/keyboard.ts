/**
 * The keyboard router. Order of precedence:
 *   1. key bursts (several keys in one chunk) are split up;
 *   2. ctrl+q / ctrl+c always work;
 *   3. an open overlay takes every other key (overlayKeys.ts);
 *   4. the bubble code editor, while open;
 *   5. global shortcuts (^k ^g ^b ^l ^t ^n ^v ^h ^p, alt+1…9, ⇧tab, pgup/pgdn);
 *   6. a pending permission request (s / S / n / e);
 *   7. the focused pane (paneKeys.ts).
 * Pasted text (bracketed paste) and F1 (read from raw stdin) are handled here too.
 */
import { appendFileSync } from "node:fs";
import { useInput, usePaste, useStdin } from "ink";
import { useEffect, useRef } from "react";
import type { Ctl } from "../app/controller.js";
import { F1, normalizeNewlines } from "../app/keys.js";
import type { Screen } from "../app/screen.js";
import * as ed from "../editor.js";
import { pasteFromClipboard, pasteText, submit } from "./composer.js";
import { historyToday } from "../../lib/history.js";
import { listNotes } from "../../lib/notes.js";
import { requestRestart, updateFromGitAsync } from "../../lib/restart.js";
import { dashboardToday } from "../../lib/dashboard.js";
import { overlayKeys } from "./overlayKeys.js";
import { chatKeys, codeEditKeys, cycleFocus, inputKeys, logsKeys, sidebarKeys } from "./paneKeys.js";

export function useKeyboard(ctl: Ctl, screen: Screen) {
  const { core, view, code, workspace: ws, agents, logs, sessions } = ctl;
  const { tab, dispatch } = core;
  const { overlay, setOverlay, editor, setEditor, focus } = view;

  // F1 is not exposed by useInput, so read it from raw stdin.
  // ctrl+h (and ctrl+backspace) arrive as "\b", which Ink reports as a plain backspace; the
  // raw chunk is seen here first, so mark it and let useInput open the history.
  const { stdin } = useStdin();
  const rawCtrlH = useRef(false);
  useEffect(() => {
    const onData = (d: Buffer) => {
      const s = d.toString();
      rawCtrlH.current = s === "\b";
      if (F1.test(s)) setOverlay((o) => (o?.kind === "help" ? null : { kind: "help" }));
    };
    stdin.on("data", onData);
    return () => {
      stdin.off("data", onData);
    };
  }, [stdin]);

  usePaste((text) => {
    const clean = normalizeNewlines(text);
    if (code.codeEdit) return code.setCe((c) => ({ ...c, editor: ed.insert(c.editor, clean) }));
    if (overlay?.kind === "agent-edit" || overlay?.kind === "note-edit") {
      setOverlay({ ...overlay, ce: { ...overlay.ce, editor: ed.insert(overlay.ce.editor, clean) } });
    } else if (overlay?.kind === "prompt") {
      setOverlay({ ...overlay, editor: ed.insert(overlay.editor, clean.replace(/\n/g, "")) });
    } else if (overlay?.kind === "palette") {
      setOverlay({ ...overlay, query: overlay.query + clean.replace(/\n/g, " "), index: 0 });
    } else if (!tab.permission) {
      view.setFocus("input");
      pasteText(ctl, clean);
    }
  });

  useInput((input, key) => {
    const ctrlH = key.backspace && rawCtrlH.current;
    rawCtrlH.current = false;
    if (process.env.CTUI_DEBUG) appendFileSync(process.env.CTUI_DEBUG, JSON.stringify({ input, key }) + "\n");
    // Keys typed in a fast burst can arrive as one chunk ("\t\t", "texto\r").
    if (!key.ctrl && !key.meta && input.length > 1 && /[\t\r]/.test(input)) {
      const text = input.replace(/[\t\r\n]/g, "");
      if (!text) {
        const tabs = (input.match(/\t/g) ?? []).length;
        for (let i = 0; i < tabs; i++) cycleFocus(ctl, screen, i);
        return;
      }
      if (overlay || tab.permission) return;
      const next = ed.insert(editor, text);
      view.setFocus("input");
      if (/\r/.test(input)) return submit(ctl, next);
      return setEditor(next);
    }

    // ---- always available
    if (key.ctrl && input === "q") return ctl.quit();
    if (key.ctrl && input === "c") {
      if (tab.busy) return sessions.interrupt(tab.id);
      if (editor.value) return setEditor(ed.emptyEditor);
      return ctl.quit();
    }

    // ---- overlays
    if (overlay) return overlayKeys(ctl, screen, overlay, input, key);

    // ---- the inline code editor owns the keyboard while it is open
    if (code.codeEdit && codeEditKeys(ctl, input, key)) return;

    // ---- global shortcuts
    const page = Math.max(1, screen.chatH - 3);
    if (key.ctrl && input === "k") return setOverlay({ kind: "palette", query: "", index: 0 });
    if (key.ctrl && input === "g") return agents.openAgents();
    if (key.ctrl && input === "p") return setOverlay({ kind: "notes", index: 0, list: listNotes() });
    if (key.ctrl && input === "r") {
      setOverlay({ kind: "restart", msg: "git pull..." });
      void updateFromGitAsync((msg) => setOverlay((o) => (o?.kind === "restart" ? { ...o, msg } : o))).then((final) => {
        setOverlay((o) => (o?.kind === "restart" ? { ...o, msg: final } : o));
        setTimeout(() => {
          requestRestart();
          ctl.quit();
        }, 600);
      });
      return;
    }
    if (key.ctrl && input === "b") return dispatch({ type: "toggle-sidebar" });
    if (key.ctrl && input === "l") return logs.streamRef.current ? view.setFocus(focus === "logs" ? "input" : "logs") : void logs.openLogs("");
    if (key.ctrl && input === "t") return ws.cycleTheme();
    if (key.ctrl && input === "n") return ws.newConversation();
    if (key.ctrl && input === "d") return setOverlay({ kind: "dashboard", data: dashboardToday() });
    // Without the kitty protocol ctrl+h is "\b" (ctrlH); with it, ctrl+h and ctrl+backspace come with key.ctrl.
    if (ctrlH || (key.ctrl && input === "h") || (key.ctrl && key.backspace)) return setOverlay({ kind: "history", data: historyToday(), scroll: 0 });
    // alt+v is the same as ctrl+v: Windows Terminal swallows ctrl+v with an image-only clipboard.
    if ((key.ctrl || key.meta) && input.toLowerCase() === "v" && !tab.permission) return void pasteFromClipboard(ctl);
    if (key.meta && /^[1-9]$/.test(input)) return ws.switchTab(Number(input) - 1);
    if (key.tab && key.shift) return ws.toggleMode();
    if (key.pageUp) return view.setScroll(Math.min(screen.maxScroll, screen.clampedScroll + page));
    if (key.pageDown) return view.setScroll(Math.max(0, screen.clampedScroll - page));

    // ---- permission prompt owns the keyboard while it is open
    if (tab.permission) {
      if (input === "s" || input === "y") return sessions.answerPermission("allow");
      if (input === "S" || input === "Y") return sessions.answerPermission("always");
      if (input === "n" || input === "N" || key.escape) return sessions.answerPermission("deny");
      if (input === "e" || input === "E") return code.startCodeEdit("perm");
      if (key.tab) return cycleFocus(ctl, screen);
      if (focus === "chat") chatKeys(ctl, screen, input, key);
      if (focus === "sidebar") sidebarKeys(ctl, input, key);
      return;
    }

    if (key.tab && !(focus === "input" && screen.suggestionOpen)) return cycleFocus(ctl, screen);

    if (focus === "sidebar") return sidebarKeys(ctl, input, key);
    if (focus === "chat") return chatKeys(ctl, screen, input, key);
    if (focus === "logs") return logsKeys(ctl, screen, input, key);
    inputKeys(ctl, screen, input, key);
  });
}
