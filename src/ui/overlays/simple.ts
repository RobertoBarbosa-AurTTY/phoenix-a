/** The small overlays: command palette, one-line prompt, the help screen and the /usage report. */
import { markdownRows } from "../../text/markdown.js";
import { type Row, blankRow } from "../../text/segments.js";
import type { Overlay } from "../app/types.js";
import { boxRows, hint, inputRows, listRows, paragraph } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

export function paletteRows(o: Extract<Overlay, { kind: "palette" }>, ctx: OverlayContext): Row[] {
  const { t, chatH, chatOuterW, paletteFiltered } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const body: Row[] = [
    { segs: [{ text: "❯ ", fg: t.accent }, { text: o.query, fg: t.white }, { text: "▌", fg: t.accent }] },
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
    ...listRows(paletteFiltered, o.index, inner, t, Math.max(3, chatH - 8), "palette"),
  ];
  if (!paletteFiltered.length) body.push({ segs: [{ text: "  nothing found", fg: t.dim }] });
  return boxRows("commands", body, chatOuterW, t, boxW);
}

const PROMPT_TITLES: Record<Extract<Overlay, { kind: "prompt" }>["purpose"], string> = {
  "new-tab": "new tab",
  secret: "secret",
  "new-agent": "new agent",
  "new-flow": "new flow",
  "new-ticket": "new ticket",
  "new-note": "new note",
  "ticket-result": "ticket",
  model: "model",
  "deepseek-key": "DeepSeek",
  "sandbase-key": "SandBase",
};

export function promptRows(o: Extract<Overlay, { kind: "prompt" }>, ctx: OverlayContext): Row[] {
  const { t, chatOuterW } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const body: Row[] = [
    { segs: [{ text: o.title, fg: t.text }] },
    blankRow(),
    // A secret is typed blind: only dots are drawn.
    ...inputRows({ editor: o.purpose === "secret" || o.purpose === "deepseek-key" || o.purpose === "sandbase-key" ? { ...o.editor, value: "•".repeat(o.editor.value.length) } : o.editor, focused: true, hint: hint(t, [["⏎", "confirm"], ["esc", "cancel"]]), maxLines: 1 }, inner, t),
  ];
  if (o.error) body.push({ segs: [{ text: o.error, fg: t.red }] });
  return boxRows(PROMPT_TITLES[o.purpose], body, chatOuterW, t, boxW);
}

const HELP_KEYS: [string, string][] = [
  ["⏎", "send"],
  ["⇧⏎ / alt+⏎", "new line"],
  ["esc / ^c", "cancel answer"],
  ["tab", "focus input → sidebar → chat"],
  ["⇧tab", "AGENT / CHAT mode"],
  ["↑ ↓", "history (input) · navigate (chat)"],
  ["⏎ in chat", "open tool · reply to message"],
  ["r in chat", "reply to the selected message"],
  ["automatic", "a big session opens another, with a short summary"],
  ["right corner", "context / aside"],
  ["pgup / pgdn", "scroll the chat"],
  ["^n", "new conversation"],
  ["^d", "today's usage and savings"],
  ["^h", "today's history: time and place of each AI"],
  ["/test", "tests in watch: scoreboard ✓ ✗ and fix · no task, the agent looks"],
  ["alt+1…9", "switch tab"],
  ["^k", "command palette"],
  ["^g", "agents (focus, analytical, tutor…)"],
  ["^p", "notes: list, new and edit"],
  ["/tickets", "tickets: done, cancel, reopen"],
  ["/flows", "rules and flows for every agent"],
  ["^b", "show/hide sidebar"],
  ["^t", "switch theme"],
  ["^q", "quit"],
  ["y Y n e", "answer a permission request"],
  ["@file", "mention file · /command · !shell"],
];

export function restartRows(o: Extract<Overlay, { kind: "restart" }>, ctx: OverlayContext): Row[] {
  const { t, chatOuterW, spinner } = ctx;
  const { boxW } = boxWidths(ctx);
  const body: Row[] = [{ segs: [{ text: `${spinner} `, fg: t.accent }, { text: o.msg, fg: t.text }] }];
  return boxRows("updating", body, chatOuterW, t, boxW);
}

export function helpRows(ctx: OverlayContext): Row[] {
  const { t, chatOuterW } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const body: Row[] = HELP_KEYS.map(([k, d]) => ({
    segs: [
      { text: k.padEnd(14), fg: t.accent },
      { text: d, fg: t.text },
    ],
  }));
  body.push(blankRow(), ...paragraph("Any key closes.", inner, t.dim));
  return boxRows("help", body, chatOuterW, t, boxW);
}

/** Claude Code's /usage report in a box: plan bars first, then what contributes to the usage. */
export function usageRows(o: Extract<Overlay, { kind: "usage" }>, ctx: OverlayContext): Row[] {
  const { t, chatOuterW } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const body: Row[] = o.error
    ? paragraph(o.error, inner, t.red)
    : o.text
      ? markdownRows(o.text, inner, t)
      : paragraph("reading /usage…", inner, t.dim);
  body.push(blankRow(), ...paragraph("Any key closes.", inner, t.dim));
  return boxRows("plan usage", body, chatOuterW, t, boxW);
}
