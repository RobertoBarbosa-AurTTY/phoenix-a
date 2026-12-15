import { I } from "./icons.js";
import { type Row, type Seg, blankRow, fit, segsWidth } from "../text/segments.js";
import type { Theme } from "../theme.js";
import type { Tab } from "../state/types.js";
import type { Ticket } from "../lib/tickets.js";

export interface SidebarView {
  focused: boolean;
  cursor: number;
  /** Pending demand tickets of this project; undefined when tickets are off. */
  tickets?: Ticket[];
  /** Finished and cancelled tickets, newest first; undefined when tickets are off. */
  history?: Ticket[];
}

export const MINI_WIDTH = 6;

/** The minimized sidebar: a thin strip of icons. */
export function buildMiniSidebar(tab: Tab, height: number, t: Theme): Row[] {
  // Two spaces each side: Nerd Font icons draw wider than one cell, so they need room to breathe.
  const icon = (text: string, fg: string, action: string): Row => ({ segs: [{ text: `  ${text}  `, fg, action }], action });
  const gap = (): Row => ({ segs: [], action: "sidebar-expand" });
  const sep = (): Row => ({ segs: [{ text: " ──── ", fg: t.line }], action: "sidebar-expand" });
  const mcpFailed = tab.mcp.some((s) => s.status === "failed");
  const mcpOk = tab.mcp.length > 0 && tab.mcp.every((s) => s.status === "connected");
  const rows: Row[] = [
    gap(),
    icon(I.expand, t.accent, "sidebar-expand"),
    gap(),
    sep(),
    gap(),
    icon(I.plus, t.green, "conv:0"),
    gap(),
    sep(),
    gap(),
    icon(I.chat, t.blue, "sidebar-expand"),
  ];
  if (tab.mcp.length) rows.push(gap(), gap(), icon(I.plug, mcpFailed ? t.red : mcpOk ? t.green : t.dim, "sidebar-expand"));
  if (tab.tasks.some((x) => x.status === "in_progress")) rows.push(gap(), gap(), icon(I.progress, t.yellow, "sidebar-expand"));
  while (rows.length < height) rows.push({ segs: [], action: "sidebar-expand" });
  return rows.slice(0, height);
}

export function buildSidebar(tab: Tab, view: SidebarView, cols: number, height: number, t: Theme): Row[] {
  const inner = cols - 2;
  const pad = (segs: Seg[], bg?: string): Row => ({ segs: [{ text: " " }, ...fit(segs, inner, bg)], bg });
  const sep = (): Row => ({ segs: [{ text: " " }, { text: "─".repeat(inner), fg: t.line }] });
  const title = (left: string, right?: string, rightColor?: string): Row => {
    const segs: Seg[] = [{ text: left, fg: t.dim }];
    if (right) {
      const gap = Math.max(1, inner - left.length - segsWidth([{ text: right }]));
      segs.push({ text: " ".repeat(gap) }, { text: right, fg: rightColor ?? t.dim });
    }
    return pad(segs);
  };

  // Lower sections first, so the blank space goes between "nova conversa" and them.
  const lower: Row[] = [];
  if (view.tickets) {
    lower.push(sep(), blankRow(), { ...title("TICKETS", view.tickets.length ? `${view.tickets.length} pendente${view.tickets.length > 1 ? "s" : ""}` : "ver", t.yellow), action: "tickets" });
    if (view.tickets.length === 0) lower.push({ ...pad([{ text: "  nenhuma demanda pendente", fg: t.dim }]), action: "tickets" });
    for (const x of view.tickets.slice(0, 4)) {
      lower.push({ ...pad([{ text: `  ${I.ticket} `, fg: t.yellow }, { text: `#${x.id} `, fg: t.dim }, { text: x.title, fg: t.text }]), action: `ticketopen:${x.id}` });
    }
    if (view.tickets.length > 4) lower.push({ ...pad([{ text: `  … +${view.tickets.length - 4}`, fg: t.dim }]), action: "tickets" });
    lower.push(blankRow());
  }
  lower.push(sep(), blankRow(), title("CONTEXTO"));
  const files = tab.contextFiles.slice(-6);
  if (files.length === 0) lower.push(pad([{ text: "  nenhum arquivo ainda", fg: t.dim }]));
  for (const f of files) lower.push(pad([{ text: `  ${I.file} `, fg: t.blue }, { text: f, fg: t.text }]));
  lower.push(blankRow(), title("MCP"));
  if (tab.mcp.length === 0) lower.push(pad([{ text: tab.sessionId ? "  nenhum servidor" : "  (inicia na 1ª mensagem)", fg: t.dim }]));
  for (const s of tab.mcp.slice(0, 5)) {
    const ok = s.status === "connected";
    const failed = s.status === "failed";
    lower.push(
      pad([
        { text: `  ${I.plug} `, fg: ok ? t.green : failed ? t.red : t.dim },
        { text: s.name, fg: ok ? t.green : t.dim },
      ]),
    );
  }
  lower.push(blankRow(), sep(), blankRow(), title("TAREFAS"));
  if (tab.tasks.length === 0) lower.push(pad([{ text: "  sem tarefas", fg: t.dim }]));
  for (const task of tab.tasks.slice(0, 6)) {
    const [icon, color] =
      task.status === "completed" ? [I.done, t.green] : task.status === "in_progress" ? [I.progress, t.yellow] : [I.todo, t.dim];
    lower.push(pad([{ text: `  ${icon} `, fg: color }, { text: task.content, fg: color }]));
  }

  // Conversations are disposable: there is no list to go back to, only a fresh start.
  const isCurrent = !tab.sessionId;
  const bg = view.focused || isCurrent ? t.selected : undefined;
  const bar: Seg = { text: isCurrent ? "▌" : " ", fg: t.accent, bg };
  const meta = isCurrent && tab.blocks.length ? "agora · em andamento" : "ctrl+n";
  const top: Row[] = [
    blankRow(),
    {
      segs: [bar, ...fit([{ text: isCurrent ? "▸ " : "  ", fg: t.white, bg }, { text: `${I.plus} nova conversa`, fg: isCurrent ? t.white : t.green }], inner, bg)],
      bg,
      action: "conv:0",
    },
    { segs: [bar, ...fit([{ text: "  " + meta, fg: t.dim, bg }], inner, bg)], bg, action: "conv:0" },
    blankRow(),
  ];

  // The ticket history sits right under "nova conversa": done work is reference, not work to do.
  if (view.history?.length) {
    top.push(sep(), blankRow(), { ...title("HISTÓRICO", String(view.history.length)), action: "tickets:all" });
    for (const x of view.history.slice(0, 4)) {
      const done = x.status === "finalizado";
      top.push({
        ...pad([
          { text: `  ${done ? I.done : I.close} `, fg: done ? t.green : t.dim },
          { text: `#${x.id} `, fg: t.dim },
          { text: x.title, fg: t.dim },
        ]),
        action: `ticketopen:${x.id}`,
      });
    }
    if (view.history.length > 4) top.push({ ...pad([{ text: `  … +${view.history.length - 4}`, fg: t.dim }]), action: "tickets:all" });
    top.push(blankRow());
  }

  const rows = [...top];
  while (rows.length < height - lower.length) rows.push(blankRow());
  return [...rows, ...lower].slice(0, height);
}
