/** The agent picker: the default style first, then each agent .md file. */
import { I } from "../icons.js";
import { tildePath } from "../../lib/system.js";
import { type Row, blankRow } from "../../text/segments.js";
import { type ListItem, boxRows, listRows, paragraph } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

export function agentsRows(index: number, ctx: OverlayContext): Row[] {
  const { t, agents, activeAgentId, chatH, chatOuterW } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const nameW = Math.max(6, ...agents.map((a) => a.name.length + (a.project ? 10 : 0))) + 2;
  const items: ListItem[] = [
    { label: `${activeAgentId ? "  " : "● "}${"Padrão".padEnd(nameW)}conciso e econômico`, detail: "" },
    ...agents.map((a) => ({
      label: `${a.id === activeAgentId ? "● " : "  "}${(a.name + (a.project ? " (projeto)" : "")).padEnd(nameW)}${a.description}`,
      detail: "",
    })),
  ];
  const sel = index ? agents[index - 1] : undefined;
  const facts = sel ? [sel.model && `modelo ${sel.model}`, sel.effort && `esforço ${sel.effort}`].filter(Boolean).join(" · ") : "";
  const body: Row[] = [
    ...listRows(items, index, inner, t, Math.max(3, chatH - 10), "agentpick"),
    blankRow(),
    ...paragraph(sel ? tildePath(sel.path) + (facts ? `  ·  ${facts}` : "") : "Sem arquivo: o estilo conciso padrão do Phoenix A.", inner, t.dim),
    blankRow(),
    {
      segs: [
        { text: " ⏎ usar ", fg: t.bg, bg: t.green, bold: true, action: `agentpick:${index}` },
        { text: "  " },
        ...(sel ? [{ text: ` ${I.edit} editar .md `, fg: t.bg, bg: t.yellow, bold: true, action: `agentedit:${index}` }, { text: "  " }] : []),
        { text: ` ${I.plus} novo `, fg: t.bg, bg: t.blue, bold: true, action: "agentnew" },
        { text: "   e editar · n novo · esc fecha", fg: t.dim },
      ],
    },
  ];
  return boxRows(`${I.agent} agentes`, body, chatOuterW, t, boxW);
}
