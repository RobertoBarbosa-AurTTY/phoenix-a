/** The model picker: every backend's models, grouped, with the tab's current one marked. */
import { MODEL_CHOICES, unavailable } from "../../providers/models.js";
import { type Row, blankRow } from "../../text/segments.js";
import { boxRows, paragraph } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

export function modelsRows(index: number, ctx: OverlayContext): Row[] {
  const { t, chatOuterW, tabModel } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const labelW = Math.max(...MODEL_CHOICES.map((m) => m.label.length)) + 2;
  const body: Row[] = [];
  let group = "";
  const known = MODEL_CHOICES.some((m) => m.id === tabModel);
  MODEL_CHOICES.forEach((m, i) => {
    if (m.group !== group) {
      group = m.group;
      const why = unavailable(m.group);
      if (body.length) body.push(blankRow());
      body.push({ segs: [{ text: ` ${m.group}`, fg: t.accent, bold: true }, ...(why ? [{ text: `  ${why}`, fg: t.yellow }] : [])] });
    }
    const sel = i === index;
    const current = m.id === tabModel;
    const text = `${current ? "●" : " "} ${m.label.padEnd(labelW)}${m.detail}`.slice(0, inner - 2).padEnd(inner - 2);
    body.push({ segs: [{ text: " " }, { text, fg: sel ? t.bg : current ? t.green : t.text, bg: sel ? t.accent : undefined, bold: sel, action: `modelpick:${i}` }] });
  });
  const other = MODEL_CHOICES.length;
  const otherText = `${!known && tabModel ? "●" : " "} other… ${!known && tabModel ? `(${tabModel})` : "type the name (e.g. claude-opus-5-5)"}`.slice(0, inner - 2).padEnd(inner - 2);
  body.push(blankRow());
  body.push({ segs: [{ text: " " }, { text: otherText, fg: index === other ? t.bg : t.dim, bg: index === other ? t.accent : undefined, action: `modelpick:${other}` }] });
  body.push(blankRow());
  body.push(...paragraph("Applies to this tab only, from the next message. ↑↓ choose · ⏎ use · esc close", inner, t.dim));
  return boxRows("model for this tab", body, chatOuterW, t, boxW);
}
