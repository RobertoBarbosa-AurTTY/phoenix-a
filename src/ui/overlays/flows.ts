/** The flows list: flows, their trigger and steps, run/edit/new buttons. */
import { I } from "../icons.js";
import { TRIGGER_LABEL } from "../../lib/flows.js";
import { tildePath } from "../../lib/system.js";
import { type Row, blankRow } from "../../text/segments.js";
import { type ListItem, boxRows, listRows, paragraph } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

export function flowsRows(index: number, ctx: OverlayContext): Row[] {
  const { t, flows, chatH, chatOuterW } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const nameW = Math.max(6, ...flows.map((f) => f.name.length + (f.project ? 10 : 0))) + 2;
  const items: ListItem[] = flows.map((f) => ({
    label: `${(f.name + (f.project ? " (project)" : "")).padEnd(nameW)}${f.description}`,
    detail: TRIGGER_LABEL[f.trigger].replace(" (rule for every agent)", ""),
  }));
  const sel = flows[index];
  const body: Row[] = [...listRows(items, index, inner, t, Math.max(3, chatH - 16), "flowpick")];
  if (!flows.length) body.push(...paragraph("No flows yet. Create one with n.", inner, t.dim));
  body.push(blankRow());
  if (sel) {
    body.push({ segs: [{ text: `when: ${TRIGGER_LABEL[sel.trigger]}`, fg: sel.trigger === "manual" ? t.dim : t.yellow }] });
    if (sel.machines.length) body.push({ segs: [{ text: `only on: ${sel.machines.join(", ")}`, fg: t.purple }] });
    if (sel.trigger === "always") body.push(...paragraph(sel.body.split("\n").slice(0, 6).join(" · "), inner, t.text));
    for (const st of sel.steps.slice(0, 8)) {
      body.push({ segs: [{ text: "  " }, ...(st.shell ? [{ text: "$ ", fg: t.yellow }, { text: st.text, fg: t.text }] : [{ text: `› ${st.text}`, fg: t.text, italic: true }])] });
    }
    body.push(...paragraph(tildePath(sel.path), inner, t.dim), blankRow());
    body.push({
      segs: [
        ...(sel.steps.length && sel.trigger !== "always" ? [{ text: " ▶ run now ", fg: t.bg, bg: t.green, bold: true, action: `flowrun:${index}` }, { text: "  " }] : []),
        { text: ` ${I.edit} edit .md `, fg: t.bg, bg: t.yellow, bold: true, action: `flowedit:${index}` },
        { text: "  " },
        { text: ` ${I.plus} new `, fg: t.bg, bg: t.blue, bold: true, action: "flownew" },
      ],
    });
  }
  body.push({ segs: [{ text: "⏎ run · e edit · n new · $ = command, text = instruction for Claude", fg: t.dim }] });
  return boxRows(`${I.tools} flows`, body, chatOuterW, t, boxW);
}
