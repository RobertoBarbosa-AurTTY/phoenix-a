/**
 * Screen layout: from the controller and the terminal size, builds every row
 * the App prints (header, sidebar, chat or overlay, logs, completion,
 * attachments, input, status bar) plus the geometry the input routers need
 * (scroll limits, pane heights, where the chat starts) and the mouse hit map.
 *
 * Screen rows, top to bottom:
 *   0–1   header (tabs)
 *   2…    sidebar | chat (1 blank row + chatH rows) · logs · completion · attachments · input
 *   last  status bar
 */
import { useEffect, useMemo } from "react";
import { humanBytes } from "../../lib/image.js";
import { previewVersion } from "../../lib/imagePreview.js";
import { tabModel } from "../../state/reducer.js";
import { deepseekPeak, isDeepseekModel } from "../../providers/deepseek.js";
import { isFreeModel } from "../../providers/sandbase.js";
import { type Row, type Seg, blankRow, fit, withBg } from "../../text/segments.js";
import { buildChat } from "../../view/chatRows.js";
import { logsRows } from "../../view/logsRows.js";
import { highlightSegs, selectedCols } from "../../view/selection.js";
import { contextCorner, headerRows, hint, inputRows, listRows, replyBar, statusRow } from "../chrome.js";
import * as ed from "../editor.js";
import { I } from "../icons.js";
import { filterPalette, paletteActions } from "../input/palette.js";
import { suggestionsFor } from "../input/suggestions.js";
import { overlayRows } from "../overlays/index.js";
import { MINI_WIDTH, buildMiniSidebar, buildSidebar } from "../sidebarRows.js";
import { FRAMES } from "./commands.js";
import type { Ctl } from "./controller.js";
import { type Hit, collectHits } from "./hits.js";

/** First screen row of the chat content (below the header and the chat's blank top row). */
export const CHAT_TOP = 3;

export function useScreen(ctl: Ctl, columns: number, termRows: number) {
  const { core, view, logs, code, agents, flows, tickets } = ctl;
  const { state, tab, theme: t } = core;
  const { focus, overlay, editor, frame } = view;
  const codeEdit = code.codeEdit;

  // A custom agent may pin its own model for this tab (its effort is applied when it is picked).
  const activeAgent = agents.activeAgent;
  const model = tabModel(tab, state, activeAgent?.model);
  const spinner = FRAMES[frame % FRAMES.length]!;

  // ---- completion and palette

  const token = ed.activeToken(editor);
  const suggestions = useMemo(() => {
    if (!token || focus !== "input" || overlay) return [];
    if (view.dismissed === `${token.kind}${token.start}`) return [];
    return suggestionsFor(token, [...state.commands, ...tab.slashCommands], view.files);
  }, [token?.kind, token?.query, token?.start, view.files, focus, overlay, view.dismissed, tab.slashCommands, state.commands]);
  const suggestionOpen = suggestions.length > 0;
  const suggestSel = Math.min(view.suggestIndex, Math.max(0, suggestions.length - 1));

  const paletteFiltered = overlay?.kind === "palette" ? filterPalette(paletteActions(ctl), overlay.query) : [];

  // ---- geometry

  const cols = Math.max(40, columns);
  const height = Math.max(12, termRows);
  const middleH = height - 3;
  const sidebarW = !state.sidebar || cols < 80 ? 0 : state.sidebarMini ? MINI_WIDTH : Math.min(34, Math.max(26, Math.floor(cols * 0.2)));
  const chatOuterW = cols - sidebarW - (sidebarW ? 1 : 0);
  const chatW = chatOuterW - 4;
  const chatX = sidebarW ? sidebarW + 1 : 0;

  const quoted = view.replyTo[tab.id];
  const aside = !!view.asideOn[tab.id];
  const marking = focus === "chat" && view.selectedTool?.startsWith("msg:");
  const who = model === "deepclaude-pro" ? "DeepClaude Pro" : model === "deepclaude-flash" ? "DeepClaude Flash" : isDeepseekModel(model) ? "DeepSeek" : isFreeModel(model) ? "DeepSeek Free" : "Claude";
  const placeholder = codeEdit
    ? "editing code in the bubble above · ctrl+s saves · esc cancels"
    : tab.permission
      ? "answer the request above: y / Y / n / e"
      : quoted
        ? "question about the marked message…"
        : marking
          ? "r replies to the marked message · ⏎ too · esc goes back"
          : tab.busy
            ? "keep typing: the message will be queued"
            : aside
              ? "side question · dropped when back in context"
              : `ask ${who} something…`;
  const inputBox = inputRows(
    {
      editor,
      focused: focus === "input" && !overlay && !tab.permission,
      placeholder,
      hint: hint(t, [["@", "file"], ["/", "command"], ["!", "shell"], ["⇧⏎", "new line"], ["esc", quoted ? "drop the reply" : "cancel"]]),
      maxLines: 6,
      corner: contextCorner(aside, t),
      border: aside ? t.yellow : undefined,
    },
    chatOuterW - 2,
    t,
  );
  const suggestRows: Row[] = suggestionOpen
    ? listRows(suggestions, suggestSel, chatOuterW - 4, t, 8, "suggest").map((r) => ({ ...r, bg: r.bg ?? t.panel }))
    : [];
  const pending = view.attachments[tab.id] ?? [];
  const attachRows: Row[] = pending.length
    ? [
        {
          segs: [
            { text: "  " },
            ...pending.flatMap((img, i): Seg[] => [
              { text: ` ${I.image} `, fg: t.accent, bg: t.toolBg },
              { text: `image ${i + 1} · ${img.width}×${img.height} · ${humanBytes(img.bytes)} `, fg: t.text, bg: t.toolBg },
              { text: `${I.close} `, fg: t.red, bg: t.toolBg, action: `rmimg:${i}` },
              { text: "  " },
            ]),
            { text: "⌫ removes the last one", fg: t.dim },
          ],
          bg: t.bg,
        },
      ]
    : [];
  const replyRows: Row[] = quoted ? replyBar(quoted, chatOuterW, t) : [];
  const logsH = logs.stream ? Math.max(6, Math.min(18, Math.floor(middleH * 0.38))) : 0;
  const chatH = Math.max(3, middleH - inputBox.length - suggestRows.length - attachRows.length - replyRows.length - logsH - 1);

  // ---- chat

  const layout = useMemo(
    () =>
      buildChat(tab, chatW, t, {
        selected: focus === "chat" ? view.selectedTool : undefined,
        frame: spinner,
        tick: frame,
        copied: view.copied,
        details: state.details,
        expanded: view.expandedGroups,
        codeEdit,
      }),
    // previewVersion: an image preview finished loading in the background.
    [tab, chatW, t, focus, view.selectedTool, frame, view.copied, state.details, view.expandedGroups, codeEdit, previewVersion()],
  );
  const toolIds = [...layout.toolRows.keys()];
  const maxScroll = Math.max(0, layout.rows.length - chatH);
  const clampedScroll = Math.min(view.scroll, maxScroll);
  /** Layout row shown at the top of the chat pane. */
  const chatStart = Math.max(0, layout.rows.length - chatH - clampedScroll);

  /** Scrolls so a tool row is on screen. */
  const ensureVisible = (toolId: string) => {
    const row = layout.toolRows.get(toolId);
    if (row === undefined) return;
    const total = layout.rows.length;
    const top = Math.max(0, total - chatH - clampedScroll);
    if (row < top) view.setScroll(Math.min(maxScroll, total - chatH - row));
    else if (row >= top + chatH) view.setScroll(Math.max(0, total - row - 1));
  };

  // Keep the bubble editor's cursor on screen while typing.
  useEffect(() => {
    const row = layout.cursorRow;
    if (row === undefined) return;
    const total = layout.rows.length;
    const top = Math.max(0, total - chatH - clampedScroll);
    if (row < top + 1) view.setScroll(Math.min(maxScroll, total - chatH - row + 1));
    else if (row >= top + chatH - 1) view.setScroll(Math.max(0, total - row - 2));
  }, [layout.cursorRow, codeEdit?.target]);

  // ---- rows

  const headRows = headerRows(state, cols, t, spinner);
  const sideRows = !sidebarW
    ? []
    : state.sidebarMini
      ? buildMiniSidebar(tab, middleH, t)
      : buildSidebar(
          tab,
          { focused: focus === "sidebar", cursor: view.sidebarCursor, tickets: state.tickets ? tickets.pendingTickets : undefined, history: state.tickets ? tickets.historyTickets : undefined, sessions: tickets.projectSessions },
          sidebarW,
          middleH,
          t,
        );

  let visible: Row[];
  if (overlay) {
    visible = [
      blankRow(),
      blankRow(),
      ...overlayRows(overlay, {
        t, chatW, chatOuterW, chatH, cwd: tab.cwd, spinner,
        project: tickets.project, projectTickets: tickets.projectTickets, pendingTickets: tickets.pendingTickets, historyTickets: tickets.historyTickets,
        projectSessions: tickets.projectSessions,
        agents: agents.agents, activeAgentId: state.agent, flows: flows.flows, paletteFiltered, tabModel: model,
      }),
    ];
  } else {
    visible = layout.rows.slice(chatStart, chatStart + chatH);
    if (clampedScroll > 0 && visible.length === chatH) {
      visible[visible.length - 1] = {
        segs: [{ text: `↓ ${clampedScroll} lines below · click, End or esc goes to the end`, fg: t.accent, bold: true }],
        action: "bottom",
      };
    }
  }
  /** A chat layout row as printed: 2-column margins, fitted to the pane. */
  const chatRowSegs = (r: Row): Seg[] => [{ text: "  " }, ...fit(withBg(r), chatW, r.bg), { text: "  " }];
  const chatRows: Row[] = [blankRow(), ...visible].map((r, i) => {
    const sel = view.selection && !overlay && i > 0 ? selectedCols(view.selection, chatStart + i - 1) : undefined;
    const segs = chatRowSegs(r);
    return { segs: sel ? highlightSegs(segs, sel[0], sel[1], t.selected, t.white) : segs, bg: t.bg, action: r.action };
  });

  const logsFinal: Row[] = logs.stream
    ? logsRows(logs.stream, { ...logs.logsView, focused: focus === "logs" }, chatW, logsH, tab.cwd, t).map((r) => ({
        segs: [{ text: "  " }, ...r.segs, { text: "  " }],
        bg: t.bg,
        action: r.action,
      }))
    : [];

  const divider: Row[] = Array.from({ length: middleH }, () => ({ segs: [{ text: "│", fg: t.line }], bg: t.panel }));
  const suggestFinal: Row[] = suggestRows.map((r) => ({
    segs: [{ text: "  ", bg: t.bg }, ...fit(withBg(r), chatOuterW - 4, r.bg)],
    bg: t.bg,
    action: r.action,
  }));
  const inputFinal: Row[] = inputBox.map((r) => ({ segs: [{ text: " ", bg: t.bg }, ...withBg(r)], bg: t.bg, action: r.action }));
  const statusFinal = [
    statusRow(tab, cols, t, {
      defaultModel: model,
      effort: state.effort,
      // The bar follows the model in use: Claude's plan, or none.
      // DeepSeek is paid per use: no plan limits to show.
      limits: isDeepseekModel(model) || isFreeModel(model) ? undefined : state.limits,
      free: isFreeModel(model),
      freeUsed: state.freeUsed,
      deepseek: isDeepseekModel(model) ? { balance: state.deepseekBalance?.usd, ...deepseekPeak() } : undefined,
      saved: state.saved,
      agent: activeAgent?.name,
      sync: ctl.sync.syncStatus,
    }),
  ];

  // ---- mouse hit map: same geometry as the JSX in App
  const hits: Hit[] = [];
  const below = CHAT_TOP + chatH;
  collectHits(hits, headRows, 0, 0, cols);
  if (sidebarW) collectHits(hits, sideRows, 0, 2, sidebarW);
  collectHits(hits, chatRows, chatX, 2, chatOuterW);
  collectHits(hits, logsFinal, chatX, below, chatOuterW);
  collectHits(hits, suggestFinal, chatX, below + logsH, chatOuterW);
  collectHits(hits, attachRows, chatX, below + logsH + suggestRows.length, chatOuterW);
  collectHits(hits, replyRows, chatX, below + logsH + suggestRows.length + attachRows.length, chatOuterW);
  collectHits(hits, inputFinal, chatX, below + logsH + suggestRows.length + attachRows.length + replyRows.length, chatOuterW);
  collectHits(hits, statusFinal, 0, height - 1, cols);

  return {
    // geometry
    cols, height, middleH, sidebarW, chatOuterW, chatW, chatX, chatH, logsH, inputH: inputBox.length,
    // chat
    layout, toolIds, maxScroll, clampedScroll, chatStart, chatRowSegs, ensureVisible,
    // completion and palette
    token, suggestions, suggestionOpen, suggestSel, paletteFiltered,
    // rows to print
    headRows, sideRows, divider, chatRows, logsFinal, suggestFinal, attachRows, replyRows, inputFinal, statusFinal,
    hits, spinner,
  };
}

export type Screen = ReturnType<typeof useScreen>;
