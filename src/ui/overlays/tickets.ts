/** The tickets panel: pending/history filter, delivery-time stats, the list and the selected ticket. */
import { basename } from "node:path";
import { I } from "../icons.js";
import { type TicketStatus, type Ticket, formatDuration, parseWhen, shortWhen, ticketStats } from "../../lib/tickets.js";
import { type Row, blankRow } from "../../text/segments.js";
import { boxRows, paragraph } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

/** The tickets the panel lists: pending only, or the history (finished and cancelled). */
export const ticketsShown = (ctx: Pick<OverlayContext, "pendingTickets" | "historyTickets">, all: boolean): Ticket[] =>
  all ? ctx.historyTickets : ctx.pendingTickets;

export function ticketsRows(index: number, all: boolean, ctx: OverlayContext): Row[] {
  const { t, chatH, chatOuterW, projectTickets, pendingTickets, historyTickets, projectSessions, project } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const list = ticketsShown(ctx, all);
  const finished = projectTickets.filter((x) => x.status === "done").length;
  const cancelled = projectTickets.filter((x) => x.status === "cancelled").length;
  /** Resolution time of the project's delivered tickets. */
  const statsRow = (): Row => {
    const st = ticketStats(projectTickets);
    if (!st.delivered) return { segs: [{ text: `${I.gauge} delivery time: no ticket done yet`, fg: t.dim }] };
    return {
      segs: [
        { text: `${I.gauge} average `, fg: t.dim },
        { text: formatDuration(st.average!), fg: t.green, bold: true },
        { text: "  ·  median ", fg: t.dim },
        { text: formatDuration(st.median!), fg: t.green, bold: true },
        { text: `  ·  ${finished} done  ·  ${cancelled} cancelled  ·  ${pendingTickets.length} open`, fg: t.dim },
      ],
    };
  };
  const color = (st: TicketStatus) => (st === "done" ? t.green : st === "cancelled" ? t.dim : t.yellow);
  const sel = list[index];
  const detail: Row[] = [];
  if (sel) {
    if (sel.scope) detail.push(...paragraph(`Scope: ${sel.scope}`, inner, t.text));
    if (sel.result) detail.push(...paragraph(`${sel.status === "cancelled" ? "Reason" : "Solution"}: ${sel.result}`, inner, color(sel.status)));
    const opened = parseWhen(sel.created);
    const when =
      sel.status === "done" && sel.delivered
        ? `opened ${shortWhen(sel.created)} · delivered ${shortWhen(sel.delivered)}${sel.minutes !== undefined ? ` (${formatDuration(sel.minutes)})` : ""}`
        : sel.status === "open" && opened
          ? `opened ${shortWhen(sel.created)} · ${formatDuration(Math.max(0, Math.round((Date.now() - opened.getTime()) / 60_000)))} ago`
          : `opened ${shortWhen(sel.created)} · ${sel.status} ${shortWhen(sel.updated)}`;
    detail.push(...paragraph(`${when} · ${basename(sel.path)}`, inner, t.dim), blankRow());
    detail.push({
      segs: [
        { text: ` ${I.done} done `, fg: t.bg, bg: t.green, bold: true, action: "ticketset:done" },
        { text: " " },
        { text: ` ${I.close} cancel `, fg: t.bg, bg: t.red, bold: true, action: "ticketset:cancelled" },
        { text: " " },
        { text: ` ${I.todo} reopen `, fg: t.bg, bg: t.yellow, bold: true, action: "ticketset:open" },
        { text: " " },
        { text: ` ${I.edit} note `, fg: t.bg, bg: t.blue, bold: true, action: "ticketedit" },
      ],
    });
  }
  /** Obsidian session notes of the project, shown on the history tab above the tickets. */
  const sessionRows: Row[] = [];
  if (all) {
    if (!projectSessions.length) sessionRows.push({ segs: [{ text: "no conversations saved in Obsidian for this project yet.", fg: t.dim }] });
    else {
      sessionRows.push({ segs: [{ text: `conversations (${projectSessions.length})`, fg: t.dim }] });
      const maxTitle = Math.max(0, inner - 14);
      for (const s of projectSessions.slice(0, 5)) {
        const title = s.title.length > maxTitle ? (maxTitle > 0 ? `${s.title.slice(0, maxTitle - 1)}…` : "") : s.title;
        sessionRows.push({
          segs: [
            { text: "  " },
            { text: shortWhen(s.started).padEnd(12), fg: t.dim },
            { text: title, fg: t.text },
          ],
        });
      }
      sessionRows.push({ segs: [{ text: "─".repeat(inner), fg: t.dim }] });
    }
  }
  const room = Math.max(3, chatH - 7 - detail.length - sessionRows.length);
  const rows: Row[] = list
    .slice(Math.max(0, Math.min(index - room + 1, list.length - room)))
    .slice(0, room)
    .map((x) => {
      const i = list.indexOf(x);
      const sel = i === index;
      const bg = sel ? t.selected : undefined;
      return {
        segs: [
          { text: sel ? "▸ " : "  ", fg: t.accent },
          { text: `#${String(x.id).padEnd(4)}`, fg: t.dim },
          { text: x.status.padEnd(11), fg: color(x.status) },
          { text: (x.minutes !== undefined ? formatDuration(x.minutes) : "").padEnd(12), fg: t.dim },
          { text: x.title, fg: sel ? t.white : t.text },
        ],
        bg,
        action: `ticketpick:${i}`,
      };
    });
  const body: Row[] = [
    {
      segs: [
        { text: all ? "  open " : " ● open ", fg: all ? t.dim : t.white, bold: !all, action: "ticketfilter:0" },
        { text: all ? " ● history " : "  history ", fg: all ? t.white : t.dim, bold: all, action: "ticketfilter:1" },
        { text: `   ${project}`, fg: t.dim },
      ],
    },
    statsRow(),
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
    ...sessionRows,
    ...rows,
  ];
  if (!list.length)
    body.push(
      ...paragraph(
        all ? "No done or cancelled tickets in this project yet." : "No open tickets. Claude opens a ticket when you ask for a piece of work.",
        inner,
        t.dim,
      ),
    );
  body.push(blankRow());
  body.push(...detail);
  body.push({ segs: [{ text: "d done · c cancel · r reopen · ⏎ note · n new · tab open/history", fg: t.dim }] });
  return boxRows(`${I.ticket} tickets`, body, chatOuterW, t, boxW);
}
