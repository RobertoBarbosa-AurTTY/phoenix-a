/** The .md file editor (agent, ticket or flow note), scrolled to keep the cursor in view. */
import { I } from "../icons.js";
import { tildePath } from "../../lib/system.js";
import type { Row } from "../../text/segments.js";
import { codeEditorRows } from "../../view/codeEdit.js";
import type { FileEditorOverlay } from "../app/types.js";
import { boxRows } from "../chrome.js";
import type { OverlayContext } from "./context.js";

export function fileEditorRows(o: FileEditorOverlay, ctx: OverlayContext): Row[] {
  const { t, chatOuterW, chatH } = ctx;
  const boxW = Math.max(40, chatOuterW - 8);
  const inner = boxW - 4;
  const all = codeEditorRows(o.ce, inner, t, "salvar");
  // Header and footer stay; the lines scroll to keep the cursor in view.
  const room = Math.max(3, chatH - 7);
  const lines = all.slice(1, -1);
  const cur = o.ce.editor.value.slice(0, o.ce.editor.cursor).split("\n").length - 1;
  const top = Math.max(0, Math.min(cur - Math.floor(room / 2), lines.length - room));
  const body: Row[] = [all[0]!, ...lines.slice(top, top + room), all[all.length - 1]!];
  body.push({ segs: [{ text: `${tildePath(o.path)}  ·  esc volta à lista`, fg: t.dim }] });
  const title = o.back === "tickets" ? `${I.ticket} ticket` : o.back === "flows" ? `${I.tools} orquestração` : `${I.agent} agente`;
  return boxRows(title, body, chatOuterW, t, boxW);
}
