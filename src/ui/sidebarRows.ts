import { relativeTime } from "../lib/system.js";
import { I } from "./icons.js";
import { type Row, type Seg, blankRow, fit, segsWidth } from "../text/segments.js";
import type { Theme } from "../theme.js";
import type { Conversation, Tab } from "../state/types.js";
import type { Ticket } from "../lib/tickets.js";

export interface SidebarView {
  focused: boolean;
  cursor: number;
  search?: string;
  /** Index of the conversation waiting for delete confirmation. */
  confirmDelete?: number;
  /** Asking whether to clear every conversation of the project. */
  confirmClear?: boolean;
  /** Pending demand tickets of this project; undefined when tickets are off. */
  tickets?: Ticket[];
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
    icon(I.search, t.text, "search"),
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

/** Items of the conversation list: index 0 is always "new conversation". */
export function sidebarItems(tab: Tab, search?: string): (Conversation | "new")[] {
  const q = search?.toLowerCase().trim();
  const list = q ? tab.conversations.filter((c) => c.title.toLowerCase().includes(q)) : tab.conversations;
  return ["new", ...list];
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

  // Lower sections first, so the conversation list gets whatever height is left.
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

  const top: Row[] = [blankRow()];
  top.push(
    view.search !== undefined
      ? pad([
          { text: "/ ", fg: t.accent },
          { text: view.search, fg: t.white },
          { text: "▌", fg: t.accent },
        ])
      : {
          segs: [
            { text: " " },
            { text: "CONVERSAS", fg: t.dim },
            { text: " ".repeat(Math.max(1, inner - 9 - 11)) },
            { text: I.search, fg: t.blue, action: "search" }, { text: " busca", fg: t.dim, action: "search" },
            { text: "  " },
            { text: I.broom, fg: t.yellow, action: "convclear" },
          ],
          action: "search",
        },
  );
  top.push(blankRow());

  if (view.confirmClear) {
    const n = tab.conversations.filter((c) => c.id !== tab.sessionId).length;
    const warn = t.warnBg;
    top.push(
      { segs: [{ text: "▌", fg: t.red, bg: warn }, ...fit([{ text: ` ${I.broom} limpar ${n} conversa${n === 1 ? "" : "s"}?`, fg: t.yellow, bold: true }], inner, warn)], bg: warn },
      { segs: [{ text: "▌", fg: t.red, bg: warn }, ...fit([{ text: "  vão para a lixeira", fg: t.text }], inner, warn)], bg: warn },
      {
        segs: [
          { text: "▌", fg: t.red, bg: warn },
          ...fit([{ text: "  " }, { text: "[s] sim", fg: t.red, bold: true, action: "convclear-yes" }, { text: "   " }, { text: "[n] não", fg: t.text, action: "convclear-no" }], inner, warn),
        ],
        bg: warn,
      },
      blankRow(),
    );
  }
  const items = sidebarItems(tab, view.search);
  const listHeight = Math.max(3, height - top.length - Math.min(lower.length, height - 8) - 1);
  const perItem = 3;
  const visible = Math.max(1, Math.floor(listHeight / perItem));
  const cursor = Math.min(view.cursor, items.length - 1);
  const start = Math.max(0, Math.min(cursor - visible + 1, items.length - visible));
  const list: Row[] = [];
  items.slice(start, start + visible).forEach((item, i) => {
    const index = start + i;
    const isCursor = view.focused && index === cursor;
    const isCurrent = item === "new" ? !tab.sessionId : item.id === tab.sessionId;
    const bg = isCursor || isCurrent ? t.selected : undefined;
    const bar: Seg = { text: isCurrent ? "▌" : " ", fg: t.accent, bg };
    const name =
      item === "new"
        ? { text: `${I.plus} nova conversa`, fg: isCurrent ? t.white : t.green }
        : { text: item.title, fg: isCurrent || isCursor ? t.white : t.text };
    const meta =
      item === "new"
        ? isCurrent && tab.blocks.length
          ? "agora · em andamento"
          : "ctrl+n"
        : `${relativeTime(item.mtime)} · ${item.messages} msgs`;
    const marker: Seg = { text: isCurrent ? "▸ " : "  ", fg: t.white, bg };
    const action = `conv:${index}`;
    if (view.confirmDelete === index && item !== "new") {
      const warn = t.warnBg;
      list.push({ segs: [{ text: "▌", fg: t.red, bg: warn }, ...fit([{ text: ` ${I.trash} excluir esta conversa?`, fg: t.yellow, bold: true }], inner, warn)], bg: warn });
      list.push({
        segs: [
          { text: "▌", fg: t.red, bg: warn },
          ...fit(
            [
              { text: "  " },
              { text: "[s] sim", fg: t.red, bold: true, action: `convdel-yes:${index}` },
              { text: "   " },
              { text: "[n] não", fg: t.text, action: "convdel-no" },
            ],
            inner,
            warn,
          ),
        ],
        bg: warn,
      });
      list.push(blankRow());
      return;
    }
    list.push({ segs: [bar, ...fit([marker, name], inner, bg)], bg, action });
    const metaSeg: Seg = { text: "  " + meta, fg: t.dim, bg };
    const del: Seg[] =
      item === "new" ? [] : [{ text: " ".repeat(Math.max(1, inner - segsWidth([metaSeg]) - 2)), bg }, { text: I.trash, fg: t.red, bg, action: `convdel:${index}` }];
    list.push({ segs: [bar, ...fit([metaSeg, ...del], inner, bg)], bg, action });
    list.push(blankRow());
  });
  if (items.length > start + visible) list.push(pad([{ text: `  … +${items.length - start - visible}`, fg: t.dim }]));

  const rows = [...top, ...list];
  while (rows.length < height - lower.length) rows.push(blankRow());
  return [...rows, ...lower].slice(0, height);
}
