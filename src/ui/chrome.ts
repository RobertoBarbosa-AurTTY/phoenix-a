import { FREE_DAILY_LIMIT, FREE_WARN_AT } from "../lib/freeQuota.js";
import { compactNumber, type Row, type Seg, fit, graphemes, segsWidth, width, wrapSegs } from "../text/segments.js";
import { I } from "./icons.js";
import { shortModel } from "../lib/system.js";
import type { Theme } from "../theme.js";
import type { AppState, ReplyRef, Tab } from "../state/types.js";
import type { PlanLimits } from "../claude/session.js";
import type { Editor } from "./editor.js";

export function headerRows(state: AppState, cols: number, t: Theme, frame: string): Row[] {
  const segs: Seg[] = [
    { text: " ✻ Phoenix A", fg: t.accent, bold: true },
    { text: "  │  ", fg: t.line },
  ];
  state.tabs.forEach((tab, i) => {
    const active = i === state.active;
    const busy = tab.permission && !active ? ` ${I.alert}` : tab.busy && !active ? ` ${frame}` : tab.unread && !active ? " ●" : "";
    segs.push({ text: `[${i + 1}] ${tab.name}${busy}`, fg: active ? t.white : t.dim, bold: active, action: `tab:${i}` });
    // Close button, only when there is another tab to fall back to.
    if (state.tabs.length > 1) segs.push({ text: " " }, { text: I.close, fg: active ? t.red : t.dim, action: `tabclose:${i}` });
    segs.push({ text: "   " });
  });
  segs.push({ text: ` ${I.plus} `, fg: t.green, action: "newtab" });
  const right: Seg[] = [{ text: `${I.help} `, fg: t.blue, action: "help" }, { text: "F1 ajuda", fg: t.dim, action: "help" }, { text: " " }];
  return [
    { segs: spread(segs, right, cols, t.bg), bg: t.bg },
    { segs: [{ text: "─".repeat(cols), fg: t.line }], bg: t.bg },
  ];
}

const EFFORT_LABEL: Record<string, string> = { low: "econômico", medium: "médio", high: "alto", xhigh: "muito alto", max: "máximo" };

export function statusRow(
  tab: Tab,
  cols: number,
  t: Theme,
  app: { defaultModel?: string; effort: string; limits?: PlanLimits; saved?: number; agent?: string; deepseek?: DeepseekView; free?: boolean; freeUsed?: number; sync?: "off" | "idle" | "running" | "error" },
): Row {
  const bg = t.statusBg;
  const pct = tab.contextWindow ? Math.min(1, tab.contextUsed / tab.contextWindow) : 0;
  const cells = 12;
  const filled = Math.round(pct * cells);
  const barColor = pct > 0.9 ? t.red : pct > 0.7 ? t.yellow : t.green;
  const sep: Seg = { text: "  │  ", fg: t.line };
  const agent = tab.mode === "agent";
  const left: Seg[] = [
    { text: " " },
    { text: agent ? "  AGENTE  " : "   CHAT   ", fg: t.bg, bg: agent ? t.accent : t.blue, bold: true, action: "mode" },
    { text: " " },
    { text: ` ${I.agent} ${app.agent ?? "padrão"} ▾ `, fg: t.bg, bg: app.agent ? t.purple : t.line, bold: true, action: "agents" },
    { text: "  " },
    { text: `${shortModel(tab.model ?? app.defaultModel)} ▾`, fg: t.text, action: "models" },
    { text: " · " },
    { text: `${EFFORT_LABEL[app.effort] ?? app.effort} ▴`, fg: app.effort === "low" ? t.green : app.effort === "high" ? t.yellow : t.text, action: "effort" },
    sep,
    { text: "ctx ", fg: t.text },
    { text: "━".repeat(filled), fg: barColor },
    { text: "━".repeat(cells - filled), fg: t.line },
    { text: ` ${Math.round(pct * 100)}%`, fg: t.dim },
    sep,
    { text: `↑ ${compactNumber(tab.tokensIn)}  ↓ ${compactNumber(tab.tokensOut)}`, fg: t.text },
  ];
  // Cache hit: prompt tokens the provider served from its cache. 0 on providers without one.
  if (tab.tokensIn > 0) {
    const hit = tab.cacheRead / tab.tokensIn;
    left.push(sep, {
      text: `${I.gauge} cache ${Math.round(hit * 100)}%`,
      fg: hit >= 0.5 ? t.green : hit > 0 ? t.yellow : t.dim,
    });
  }
  const saved: Seg = { text: `⇄ ≈${compactNumber(app.saved ?? 0)} poupados hoje`, fg: t.green };
  if (app.saved) left.push(sep, saved);
  if (tab.branch) left.push(sep, { text: `${I.branch} ${tab.branch}`, fg: t.purple });
  const usage: Seg[] = app.deepseek
    ? deepseekSegs(app.deepseek, tab.costUsd ?? 0, t)
    : app.free
      ? [{ text: `${I.gauge} free ${app.freeUsed ?? 0}/${FREE_DAILY_LIMIT}`, fg: (app.freeUsed ?? 0) >= FREE_DAILY_LIMIT ? t.red : (app.freeUsed ?? 0) >= FREE_WARN_AT ? t.yellow : t.green }]
      : limitSegs(app.limits, t);
  left.push(sep, ...usage, { text: " " });
  if (segsWidth(left) > cols) saved.text = `⇄ ≈${compactNumber(app.saved ?? 0)}`; // narrow terminal: short form
  const sync: Seg[] =
    app.sync && app.sync !== "off"
      ? [{ text: app.sync === "error" ? "⟳ offline" : "⟳", fg: app.sync === "error" ? t.red : app.sync === "running" ? t.accent : t.dim, action: "sync" }, { text: "  " }]
      : [];
  const right: Seg[] = [
    ...sync,
    { text: "^k comandos", fg: t.dim, action: "palette" },
    { text: "  " },
    { text: "^b painel", fg: t.dim, action: "sidebar" },
    { text: "  " },
    { text: "^t tema", fg: t.dim, action: "theme" },
    { text: "  " },
    { text: "^q sair", fg: t.dim, action: "quit" },
    { text: " " },
  ];
  return { segs: spread(left, right, cols, bg), bg };
}

/** What the status bar shows for DeepSeek, which bills per token instead of a plan. */
export interface DeepseekView {
  balance?: number;
  peak: boolean;
  /** When peak (or off-peak) ends. */
  until: Date;
}

/** Cents need more digits than dollars to move at all. */
export function usd(v: number): string {
  return `$${v.toFixed(v < 0.01 ? 4 : v < 1 ? 3 : 2)}`;
}

/** "balance $1.97 · conversation $0.004 · peak 2× until 07:00" */
function deepseekSegs(d: DeepseekView, cost: number, t: Theme): Seg[] {
  const balColor = d.balance === undefined ? t.dim : d.balance < 0.5 ? t.red : d.balance < 1 ? t.yellow : t.green;
  const soon = d.until.getTime() - Date.now() < 20 * 60 * 60_000;
  const when = d.until.toLocaleString("pt-BR", soon ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return [
    { text: `${I.gauge} saldo `, fg: t.dim, action: "usage" },
    { text: d.balance === undefined ? "—" : `$${d.balance.toFixed(2)}`, fg: balColor, action: "usage" },
    { text: " · conversa ", fg: t.dim, action: "usage" },
    { text: usd(cost), fg: t.text, action: "usage" },
    { text: " · ", fg: t.dim, action: "usage" },
    d.peak
      ? { text: `pico 2× até ${when}`, fg: t.yellow, bold: true, action: "usage" }
      : { text: `fora de pico até ${when}`, fg: t.green, action: "usage" },
  ];
}

/** "plan: session ━━━ 33% · week ━━━ 54%"; dim when the numbers are over an hour old. */
function limitSegs(l: PlanLimits | undefined, t: Theme): Seg[] {
  if (!l || (l.session === undefined && l.week === undefined)) return [{ text: `${I.gauge} plano: —`, fg: t.dim, action: "usage" }];
  const stale = Date.now() - l.at > 60 * 60_000;
  const part = (label: string, v: number | undefined): Seg[] => {
    if (v === undefined) return [];
    const color = stale ? t.dim : v >= 0.85 ? t.red : v >= 0.6 ? t.yellow : t.green;
    const cells = 6;
    const filled = Math.round(Math.min(1, v) * cells);
    return [
      { text: `${label} `, fg: t.dim, action: "usage" },
      { text: "━".repeat(filled), fg: color, action: "usage" },
      { text: "━".repeat(cells - filled), fg: t.line, action: "usage" },
      { text: ` ${Math.round(v * 100)}%`, fg: color, action: "usage" },
    ];
  };
  const now = Date.now() / 1000;
  const session = part("sessão", l.sessionResets && l.sessionResets < now ? 0 : l.session);
  const week = part("semana", l.weekResets && l.weekResets < now ? 0 : l.week);
  return [{ text: `${I.gauge} `, fg: t.blue, action: "usage" }, ...session, ...(session.length && week.length ? [{ text: "  " }] : []), ...week];
}

/** Puts `left` at the start and `right` at the end, dropping `right` if it does not fit. */
function spread(left: Seg[], right: Seg[], cols: number, bg: string): Seg[] {
  const lw = segsWidth(left);
  const rw = segsWidth(right);
  if (lw + rw + 1 > cols) return fit(left, cols, bg);
  return [...left, { text: " ".repeat(cols - lw - rw) }, ...right];
}

/** The quote sitting above the input: who wrote the message, a one-line excerpt, and a way to drop it. */
export function replyBar(reply: ReplyRef, cols: number, t: Theme): Row[] {
  const bg = t.toolBg;
  const right: Seg[] = [{ text: ` ${I.close} `, fg: t.red, bg, action: "unreply" }];
  const left: Seg[] = [
    { text: ` ${I.reply} `, fg: t.bg, bg: t.accent, bold: true },
    { text: ` respondendo ${reply.author}`, fg: t.text, bg },
  ];
  const gap = cols - segsWidth(left) - segsWidth(right);
  const head = gap >= 1 ? [...left, { text: " ".repeat(gap), bg }, ...right] : fit([...left, ...right], cols, bg);
  const excerpt: Seg[] = [
    { text: " ▎ ", fg: t.accent, bg },
    { text: reply.excerpt, fg: t.dim, bg },
  ];
  return [
    { segs: head, bg },
    { segs: fit(excerpt, cols, bg), bg },
  ];
}

// ------------------------------------------------------------- input

export interface InputView {
  editor: Editor;
  focused: boolean;
  title?: string;
  placeholder?: string;
  hint: Seg[];
  maxLines: number;
  /** Pinned on the right of the top border. The context switch lives there. */
  corner?: Seg[];
  /** Border color. The aside mode paints the box so the switch is obvious. */
  border?: string;
}

/** The right-corner switch: "contexto" keeps the message, "à parte" is a side question. */
export function contextCorner(aside: boolean, t: Theme): Seg[] {
  if (aside) return [{ text: " à parte ", fg: t.bg, bg: t.yellow, bold: true, action: "aside:toggle" }];
  return [{ text: " contexto ", fg: t.text, action: "aside:toggle" }];
}

/** The rounded input box: border, text with cursor, hint line. */
export function inputRows(v: InputView, cols: number, t: Theme): Row[] {
  // No fill inside the border: the line sits mid-cell, so a cell background would spill past it.
  const bg = undefined;
  const border = v.border ?? (v.focused ? t.accent : t.line);
  const inner = cols - 4;
  const textCols = inner - 2;

  // Hard-wrap each logical line, remembering where the cursor lands.
  const visual: { segs: Seg[]; first: boolean }[] = [];
  let cursorRow = 0;
  let offset = 0;
  const lines = v.editor.value.split("\n");
  lines.forEach((line, li) => {
    const parts: string[] = [];
    let cur = "";
    let curW = 0;
    for (const g of graphemes(line)) {
      const gw = width(g);
      if (curW + gw > textCols - 1) {
        parts.push(cur);
        cur = "";
        curW = 0;
      }
      cur += g;
      curW += gw;
    }
    parts.push(cur);
    let pos = offset;
    parts.forEach((part, pi) => {
      const start = pos;
      const endPos = pos + part.length;
      const isLastPart = pi === parts.length - 1;
      const hasCursor =
        v.focused && v.editor.cursor >= start && (v.editor.cursor < endPos || (isLastPart && v.editor.cursor === endPos));
      const segs: Seg[] = [];
      if (hasCursor) {
        const at = v.editor.cursor - start;
        const before = part.slice(0, at);
        const ch = graphemes(part.slice(at))[0];
        const after = ch ? part.slice(at + ch.length) : "";
        segs.push({ text: before, fg: t.text });
        if (ch) segs.push({ text: ch, fg: t.bg, bg: t.accent });
        else segs.push({ text: "▌", fg: t.accent });
        segs.push({ text: after, fg: t.text });
        cursorRow = visual.length;
      } else {
        segs.push({ text: part, fg: t.text });
      }
      visual.push({ segs, first: li === 0 && pi === 0 });
      pos = endPos;
    });
    offset += line.length + 1;
  });

  if (!v.editor.value && v.placeholder) {
    visual[0] = {
      segs: [...(v.focused ? [{ text: "▌", fg: t.accent }] : []), { text: v.placeholder, fg: t.dim }],
      first: true,
    };
  }

  const start = Math.max(0, Math.min(cursorRow - v.maxLines + 1, visual.length - v.maxLines));
  const shown = visual.slice(start, start + v.maxLines);

  const titleSegs: Seg[] = v.title ? [{ text: ` ${v.title} `, fg: t.yellow, bold: true }] : [];
  const top = "╭─";
  const rows: Row[] = [];
  const titleW = segsWidth(titleSegs);
  const corner = v.corner ?? [];
  const cornerW = segsWidth(corner);
  const room = cols - 3 - titleW;
  const usedCorner = cornerW > 0 && cornerW < room ? corner : [];
  rows.push({
    segs: [
      { text: top, fg: border },
      ...titleSegs,
      { text: "─".repeat(Math.max(0, room - segsWidth(usedCorner))), fg: border },
      ...usedCorner,
      { text: "╮", fg: border },
    ],
  });
  const boxed = (segs: Seg[]): Row => ({
    segs: [{ text: "│ ", fg: border }, ...fit(segs, inner, bg), { text: " │", fg: border }],
    action: "focus:input",
  });
  shown.forEach((line, i) => {
    const prefix: Seg = line.first && start + i === 0 ? { text: "❯ ", fg: t.accent } : { text: "  " };
    rows.push(boxed([prefix, ...line.segs]));
  });
  rows.push(boxed(v.hint));
  rows.push({ segs: [{ text: "╰" + "─".repeat(Math.max(0, cols - 2)) + "╯", fg: border }] });
  return rows;
}

export function hint(t: Theme, items: [string, string][]): Seg[] {
  return items.flatMap(([k, label]) => [
    { text: k, fg: t.accent },
    { text: ` ${label}   `, fg: t.dim },
  ]);
}

// ------------------------------------------------------------- overlays

export interface ListItem {
  label: string;
  detail?: string;
}

/** A centered rounded box, used by the palette, prompts and help. */
export function boxRows(title: string, body: Row[], cols: number, t: Theme, boxW = Math.min(72, cols - 4)): Row[] {
  const inner = boxW - 4;
  const left = Math.max(0, Math.floor((cols - boxW) / 2));
  const pad: Seg = { text: " ".repeat(left) };
  const titleSeg: Seg[] = [{ text: ` ${title} `, fg: t.accent, bold: true }];
  const tw = segsWidth(titleSeg);
  return [
    { segs: [pad, { text: "╭─", fg: t.accent }, ...titleSeg, { text: "─".repeat(Math.max(0, boxW - 3 - tw)) + "╮", fg: t.accent }] },
    ...body.map((r) => ({
      action: r.action,
      segs: [pad, { text: "│ ", fg: t.accent }, ...fit(r.segs.map((s) => ({ ...s, bg: s.bg ?? r.bg })), inner, r.bg), { text: " │", fg: t.accent }],
    })),
    { segs: [pad, { text: "╰" + "─".repeat(boxW - 2) + "╯", fg: t.accent }] },
  ];
}

export function listRows(items: ListItem[], index: number, inner: number, t: Theme, max = 12, prefix = "item"): Row[] {
  const start = Math.max(0, Math.min(index - max + 1, items.length - max));
  return items.slice(start, start + max).map((item, i) => {
    const sel = start + i === index;
    const bg = sel ? t.selected : undefined;
    const detail: Seg[] = item.detail ? [{ text: item.detail, fg: t.dim }] : [];
    const label: Seg[] = [{ text: sel ? "▸ " : "  ", fg: t.accent }, { text: item.label, fg: sel ? t.white : t.text }];
    const gap = Math.max(1, inner - segsWidth(label) - segsWidth(detail));
    return { segs: [...label, { text: " ".repeat(gap) }, ...detail], bg, action: `${prefix}:${start + i}` };
  });
}

export function paragraph(text: string, inner: number, fg: string): Row[] {
  return wrapSegs([{ text, fg }], inner).map((segs) => ({ segs }));
}
