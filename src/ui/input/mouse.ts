/**
 * Mouse and window focus. main.tsx filters mouse reports out of stdin and
 * emits them on an EventEmitter ("mouse", "focus"); here they become
 * selection (drag in the chat copies on release), wheel scrolling and clicks
 * on the hit map built by the screen.
 */
import type { EventEmitter } from "node:events";
import { appendFileSync } from "node:fs";
import { useEffect, useRef } from "react";
import { copyToClipboard } from "../../lib/clipboard.js";
import type { MouseEvent } from "../../lib/terminal.js";
import { shownLines } from "../../view/logsRows.js";
import { type Point, selectionText } from "../../view/selection.js";
import type { Ctl } from "../app/controller.js";
import { findHit } from "../app/hits.js";
import { CHAT_TOP, type Screen } from "../app/screen.js";
import { I } from "../icons.js";
import { historyMaxScroll } from "../overlays/history.js";
import { runAction } from "./actions.js";

export function useMouse(ctl: Ctl, screen: Screen, emitter: EventEmitter | undefined) {
  const { core, view, logs, code } = ctl;
  const { dispatch, stateRef } = core;
  const { overlay, setOverlay, selection, selAnchor } = view;
  const { chatStart, chatH, chatX, chatOuterW, logsH, sidebarW, maxScroll } = screen;

  const handler = (e: MouseEvent) => {
    // Dragging in the chat selects text; releasing copies it.
    const chatPoint = (): Point => ({
      row: chatStart + Math.max(0, Math.min(chatH - 1, e.y - CHAT_TOP)),
      col: Math.max(0, Math.min(chatOuterW - 1, e.x - chatX)),
    });
    if (e.kind === "drag" && selAnchor.current) return view.setSelection({ a: selAnchor.current, b: chatPoint() });
    if (e.kind === "release" && selAnchor.current) {
      selAnchor.current = undefined;
      const rows = screen.layout.rows;
      const text = selection ? selectionText(selection, (row) => rows[row] && screen.chatRowSegs(rows[row]!)) : "";
      if (text) copyToClipboard(text).then(() => core.notice(`${I.copy} copied: ${text.split("\n").length} line(s)`));
      return;
    }
    if (e.kind === "press" && e.button === 0) {
      const inChat = !overlay && e.y >= CHAT_TOP && e.y < CHAT_TOP + chatH && e.x >= chatX && e.x < chatX + chatOuterW;
      selAnchor.current = inChat ? chatPoint() : undefined;
      if (selection) view.setSelection(undefined);
    }
    // The wheel scrolls whatever is under the pointer.
    if (e.kind === "wheel-up" || e.kind === "wheel-down") {
      const dir = e.kind === "wheel-up" ? -1 : 1;
      const stream = logs.streamRef.current;
      if (overlay?.kind === "palette") {
        setOverlay({ ...overlay, index: Math.max(0, Math.min(screen.paletteFiltered.length - 1, overlay.index + dir)) });
      } else if (overlay?.kind === "history") {
        const max = historyMaxScroll(overlay.data, chatH);
        setOverlay({ ...overlay, scroll: Math.max(0, Math.min(max, overlay.scroll - dir * 3)) });
      } else if (stream && e.x >= chatX && e.y >= CHAT_TOP + chatH && e.y < CHAT_TOP + chatH + logsH) {
        const max = Math.max(0, shownLines(stream, logs.logsView.errorsOnly).length - (logsH - 1));
        logs.setLogsView((v) => ({ ...v, scroll: Math.max(0, Math.min(max, v.scroll - dir * 3)) }));
      } else if (sidebarW && e.x < sidebarW && e.y >= 2) {
        // Nothing to scroll in the sidebar.
      } else {
        view.setScroll((s) => Math.max(0, Math.min(maxScroll, Math.min(s, maxScroll) - dir * 3)));
      }
      return;
    }
    if (e.kind !== "press" || e.button !== 0) return;
    if (overlay?.kind === "help" || overlay?.kind === "dashboard" || overlay?.kind === "history" || overlay?.kind === "usage") return setOverlay(null);
    const hit = findHit(screen.hits, e.x, e.y);
    if (!hit) {
      if (overlay) setOverlay(null);
      return;
    }
    // Clicks inside a code editor place the cursor.
    const pos = hit.action.match(/^ce:pos:(\d+):(\d+)$/);
    if (pos) return code.placeCodeCursor(Number(pos[1]), Number(pos[2]) + (e.x - hit.x0));
    const eol = hit.action.match(/^ce:eol:(\d+)$/);
    if (eol) return code.placeCodeCursor(Number(eol[1]), "end");
    runAction(ctl, screen, hit.action);
  };

  // Subscribed once; events reach the latest render's handler through the ref.
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!emitter) return;
    const onMouse = (e: MouseEvent) => handlerRef.current(e);
    const onFocus = (focused: boolean) => {
      if (process.env.CTUI_DEBUG) appendFileSync(process.env.CTUI_DEBUG, JSON.stringify({ focus: focused }) + "\n");
      view.windowFocused.current = focused;
      const app = stateRef.current;
      const active = app.tabs[app.active];
      if (focused && active?.unread) dispatch({ type: "set-unread", tabId: active.id, unread: false });
    };
    emitter.on("mouse", onMouse);
    emitter.on("focus", onFocus);
    return () => {
      emitter.off("mouse", onMouse);
      emitter.off("focus", onFocus);
    };
  }, [emitter]);
}
