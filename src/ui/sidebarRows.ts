import { I } from "./icons.js";
import { type Row, type Seg, blankRow, fit, segsWidth } from "../text/segments.js";
import type { Theme } from "../theme.js";
import type { Tab } from "../state/types.js";
import { type Ticket, shortWhen } from "../lib/tickets.js";
import type { SessionNote } from "../lib/sessionNotes.js";

export interface SidebarView {
  focused: boolean;
  cursor: number;
  /** Open demand tickets of this project; undefined when tickets are off. */
  tickets?: Ticket[];
  /** Finished and cancelled tickets, newest first; undefined when tickets are off. */
  history?: Ticket[];
  /** Obsidian session notes of this project, newest first. */
  sessions?: SessionNote[];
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

  // Lower sections first, so the blank space goes between "new conversation" and them.
  const lower: Row[] = [];
  if (view.tickets) {
    lower.push(sep(), blankRow(), { ...title("TICKETS", view.tickets.length ? `${view.tickets.length} open` : "view", t.yellow), action: "tickets" });
    if (view.tickets.length === 0) lower.push({ ...pad([{ text: "  no open requests", fg: t.dim }]), action: "tickets" });
    for (const x of view.tickets.slice(0, 4)) {
      lower.push({ ...pad([{ text: `  ${I.ticket} `, fg: t.yellow }, { text: `#${x.id} `, fg: t.dim }, { text: x.title, fg: t.text }]), action: `ticketopen:${x.id}` });
    }
    if (view.tickets.length > 4) lower.push({ ...pad([{ text: `  … +${view.tickets.length - 4}`, fg: t.dim }]), action: "tickets" });
    lower.push(blankRow());
  }
  lower.push(sep(), blankRow(), title("CONTEXT"));
  const files = tab.contextFiles.slice(-6);
  if (files.length === 0) lower.push(pad([{ text: "  no files yet", fg: t.dim }]));
  for (const f of files) lower.push(pad([{ text: `  ${I.file} `, fg: t.blue }, { text: f, fg: t.text }]));
  lower.push(blankRow(), title("MCP"));
  if (tab.mcp.length === 0) lower.push(pad([{ text: tab.sessionId ? "  no servers" : "  (starts on the 1st message)", fg: t.dim }]));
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
  lower.push(blankRow(), sep(), blankRow(), title("TASKS"));
  if (tab.tasks.length === 0) lower.push(pad([{ text: "  no tasks", fg: t.dim }]));
  for (const task of tab.tasks.slice(0, 6)) {
    const [icon, color] =
      task.status === "completed" ? [I.done, t.green] : task.status === "in_progress" ? [I.progress, t.yellow] : [I.todo, t.dim];
    lower.push(pad([{ text: `  ${icon} `, fg: color }, { text: task.content, fg: color }]));
  }

  // Conversations are disposable: there is no list to go back to, only a fresh start.
  const isCurrent = !tab.sessionId;
  const bg = view.focused || isCurrent ? t.selected : undefined;
  const bar: Seg = { text: isCurrent ? "▌" : " ", fg: t.accent, bg };
  const meta = isCurrent && tab.blocks.length ? "now · in progress" : "ctrl+n";
  const top: Row[] = [
    blankRow(),
    {
      segs: [bar, ...fit([{ text: isCurrent ? "▸ " : "  ", fg: t.white, bg }, { text: `${I.plus} new conversation`, fg: isCurrent ? t.white : t.green }], inner, bg)],
      bg,
      action: "conv:0",
    },
    { segs: [bar, ...fit([{ text: "  " + meta, fg: t.dim, bg }], inner, bg)], bg, action: "conv:0" },
    blankRow(),
  ];

  // Past conversations (Obsidian session notes) sit right under "new conversation".
  if (view.sessions?.length) {
    top.push(sep(), blankRow(), { ...title("CONVERSATIONS", String(view.sessions.length)), action: "tickets:all" });
    for (const s of view.sessions.slice(0, 5)) {
      const open = s.id === tab.sessionId;
      top.push({ ...pad([{ text: `  ${shortWhen(s.started)} `, fg: t.dim }, { text: s.title, fg: open ? t.accent : t.text }]), action: `conv:${s.id}` });
    }
    if (view.sessions.length > 5) top.push({ ...pad([{ text: `  … +${view.sessions.length - 5}`, fg: t.dim }]), action: "tickets:all" });
    top.push(blankRow());
  }

  // The ticket history sits right under "new conversation": done work is reference, not work to do.
  if (view.history?.length) {
    top.push(sep(), blankRow(), { ...title("HISTORY", String(view.history.length)), action: "tickets:all" });
    for (const x of view.history.slice(0, 4)) {
      const done = x.status === "done";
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
