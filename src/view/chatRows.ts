import { isAbsolute, relative } from "node:path";
import { I } from "../ui/icons.js";
import { linkify } from "../lib/sourceRefs.js";
import { previewVersion } from "../lib/imagePreview.js";
import { codeBlockRows, copyStore, markdownRows } from "../text/markdown.js";
import { type Row, type Seg, blankRow, fit, sanitize, segsWidth, width, wrapRows, wrapSegs } from "../text/segments.js";
import type { Theme } from "../theme.js";
import type { Agent, Block, DiffInfo, FlowBlock, FlowStep, Permission, ReplyRef, Tab, ToolBlock } from "../state/types.js";
import { type CodeEdit, codeEditorRows } from "./codeEdit.js";
import { lumeRows } from "./mascot.js";
import { shortModel } from "../lib/system.js";

export interface ChatLayout {
  rows: Row[];
  /** Row index of each keyboard target: a tool, a folded group, or a message (`msg:<id>`). */
  toolRows: Map<string, number>;
  /** Row of the inline code editor's cursor line, to keep it on screen. */
  cursorRow?: number;
}

interface Ctx {
  cols: number;
  t: Theme;
  cwd: string;
  /** Where relative image paths in answers are looked up. */
  imageRoots: string[];
  selected?: string;
  frame: string;
  /** UI frame counter, for the welcome mascot. */
  tick?: number;
  waiting?: string;
  copied?: string;
  details: boolean;
  expanded: Set<string>;
  codeEdit?: CodeEdit;
}

/** Columns of padding inside a bubble, on each side. */
const PAD = 2;

const cache = new WeakMap<Block, { key: string; rows: Row[] }>();

export interface ChatOptions {
  /** Action id of the keyboard-selected row ("tool:<id>", "group:<id>" or "msg:<id>"). */
  selected?: string;
  frame: string;
  tick?: number;
  agent?: Agent;
  copied?: string;
  details: boolean;
  expanded: Set<string>;
  codeEdit?: CodeEdit;
}

export function buildChat(tab: Tab, cols: number, t: Theme, o: ChatOptions): ChatLayout {
  const ctx: Ctx = { cols, t, cwd: tab.cwd, imageRoots: [tab.cwd], waiting: tab.permission?.toolUseId, ...o };
  const toolRows = new Map<string, number>();
  if (tab.blocks.length === 0) return { rows: welcomeRows(tab, ctx), toolRows };

  const claudeW = claudeWidth(cols);
  const rows: Row[] = [];
  let asideTurn = false;
  for (const turn of groupTurns(tab.blocks)) {
    if (rows.length > 0) rows.push(blankRow());
    if (turn.kind === "user") {
      asideTurn = !!turn.block.aside;
      rows.push(...userBubble(turn.block, ctx));
    } else if (turn.kind === "claude") rows.push(...claudeBubble(turn.blocks, ctx, claudeW, asideTurn));
    else rows.push(...blockRows(turn.block, { ...ctx, cols: claudeW }));
  }

  if (tab.permission) {
    rows.push(blankRow(), ...permissionRows(tab.permission, { ...ctx, cols: claudeW }));
  }
  const status = statusText(tab);
  if (status) {
    rows.push(blankRow(), {
      segs: [
        { text: ` ${ctx.frame}`, fg: t.accent },
        { text: ` ${status}`, fg: t.dim },
      ],
    });
  }
  tab.queue.forEach((q, i) => {
    rows.push(
      blankRow(),
      ...userBubble(
        { kind: "user", id: `queued-${i}`, text: `${q.display ?? q.text}\n(na fila${q.images?.length ? ` · ${q.images.length} imagem(ns)` : ""})`, reply: q.reply, aside: q.aside },
        { ...ctx, t: dimTheme(t) },
      ),
    );
  });
  let cursorRow: number | undefined;
  const ce = o.codeEdit;
  const curLine = ce ? ce.editor.value.slice(0, ce.editor.cursor).split("\n").length - 1 : -1;
  rows.forEach((r, i) => {
    const action = r.action;
    // First row of a message wins, so ↑↓ lands on the start of it and a click anywhere still hits the same id.
    if (action && (action.startsWith("tool:") || action.startsWith("group:") || action.startsWith("msg:")) && !toolRows.has(action)) {
      toolRows.set(action, i);
    }
    if (ce && cursorRow === undefined && r.segs.some((s) => s.action === `ce:eol:${curLine}`)) cursorRow = i;
  });
  return { rows, toolRows, cursorRow };
}

const claudeWidth = (cols: number) => (cols >= 70 ? Math.min(cols - 6, 120) : cols);

type Turn =
  | { kind: "user"; block: Extract<Block, { kind: "user" }> }
  | { kind: "claude"; blocks: Block[] }
  | { kind: "other"; block: Block };

function groupTurns(blocks: Block[]): Turn[] {
  const turns: Turn[] = [];
  for (const b of blocks) {
    if (b.kind === "user") turns.push({ kind: "user", block: b });
    else if (b.kind === "text" || b.kind === "tool") {
      const last = turns[turns.length - 1];
      if (last?.kind === "claude") last.blocks.push(b);
      else turns.push({ kind: "claude", blocks: [b] });
    } else turns.push({ kind: "other", block: b });
  }
  return turns;
}

function hhmm(ms: number | undefined): string {
  if (!ms) return "";
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Copy button for a command box (Bash tool or `!` shell). */
function copyCommand(id: string, command: string, ctx: Ctx): Seg[] {
  const action = `copy:cmd:${id}`;
  copyStore.set(action, command);
  return [copyButton(action, ctx), { text: " " }];
}

function copyButton(action: string, ctx: Ctx): Seg {
  const done = ctx.copied === action;
  return { text: done ? `${I.check} copiado` : `${I.copy} copiar`, fg: done ? ctx.t.green : ctx.t.dim, action };
}

/** Wraps rows in a rounded bubble of width `w`, starting `left` columns in. */
function bubble(content: Row[], w: number, bg: string, left: number): Row[] {
  const inner = w - PAD * 2;
  const offset: Seg[] = left > 0 ? [{ text: " ".repeat(left) }] : [];
  const side: Seg = { text: " ".repeat(PAD), bg };
  return [
    { segs: [...offset, { text: "▗" + "▄".repeat(Math.max(0, w - 2)) + "▖", fg: bg }] },
    ...content.map((r) => ({
      action: r.action,
      segs: [...offset, side, ...fit(withBg(r, r.bg ?? bg), inner, r.bg ?? bg), side],
    })),
    { segs: [...offset, { text: "▝" + "▀".repeat(Math.max(0, w - 2)) + "▘", fg: bg }] },
  ];
}

function withBg(r: Row, bg: string): Seg[] {
  return r.segs.map((s) => (s.bg ? s : { ...s, bg }));
}

/** A line that looks like a log or stack trace. */
const LOG_LINE =
  /^\s*(at\s+\S.*[(:]|\w*(Error|Exception)\b:?|Traceback|File ".+", line \d+|\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}|\[?(ERROR|WARN|WARNING|INFO|DEBUG|FATAL)\b)/;
/** "motivo do bug Error: …": where the log starts in the middle of a line. */
const LOG_START = /\b\w*(Error|Exception):/;

/** Splits a user message into prose and code: ``` fences, and runs of 2+ log lines. */
function userParts(text: string): { code?: string; lines: string[] }[] {
  const parts: { code?: string; lines: string[] }[] = [];
  const push = (lines: string[], code?: string) => {
    const last = parts[parts.length - 1];
    if (last && code === undefined && last.code === undefined) last.lines.push(...lines);
    else parts.push({ code, lines });
  };
  const src = text.split("\n");
  let i = 0;
  while (i < src.length) {
    const line = src[i]!;
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < src.length && !src[i]!.trimStart().startsWith(fence[1]!)) code.push(src[i++]!);
      i++;
      push(code, fence[2] || "código");
      continue;
    }
    const start = LOG_LINE.test(line) ? 0 : (line.match(LOG_START)?.index ?? -1);
    let end = i + 1;
    while (end < src.length && LOG_LINE.test(src[end]!)) end++;
    if (start >= 0 && end - i >= 2) {
      if (start > 0) push([line.slice(0, start).trim()]);
      push([line.slice(start).trim(), ...src.slice(i + 1, end).map((l) => l.trim())], "shell");
      i = end;
      continue;
    }
    push([line]);
    i++;
  }
  return parts;
}

/** Gives every row of a message the same `msg:<id>`, without covering a more specific action. */
function tagMessage(rows: Row[], action: string | undefined): Row[] {
  if (!action) return rows;
  return rows.map((r) => (r.action ? r : { ...r, action }));
}

/** The quoted message drawn inside the bubble that answers it. */
function quoteLines(reply: ReplyRef, maxInner: number, t: Theme): Seg[][] {
  const bar: Seg = { text: "▎ ", fg: t.accent };
  const body = wrapSegs([{ text: reply.excerpt, fg: t.dim }], Math.max(4, maxInner - 2)).map((segs) => [bar, ...segs]);
  return [[bar, { text: reply.author, fg: t.accent, bold: true }], ...body];
}

function userBubble(b: Extract<Block, { kind: "user" }>, ctx: Ctx): Row[] {
  const { t, cols } = ctx;
  const maxInner = Math.max(8, Math.min(Math.floor(cols * 0.72), 96) - PAD * 2);
  const text = sanitize(b.text).replace(/\s+$/, "");
  const selectable = !b.id.startsWith("queued-");
  const action = selectable ? `msg:${b.id}` : undefined;
  const on = action !== undefined && ctx.selected === action;
  const lines: Seg[][] = [];
  if (text)
    userParts(text).forEach((p, n) => {
      if (lines.length) lines.push([]);
      if (p.code === undefined) {
        const prose = p.lines.join("\n").trim();
        if (prose) lines.push(...wrapSegs([{ text: prose, fg: t.white }], maxInner));
        else if (lines.length) lines.pop();
        return;
      }
      const action = `copy:umsg:${b.id}:${n}`;
      copyStore.set(action, p.lines.join("\n"));
      lines.push(...codeBlockRows(p.lines, p.code, maxInner, t, action, ctx.copied === action).map((r) => fit(withBg(r, r.bg ?? t.codeBg), maxInner, r.bg ?? t.codeBg)));
    });
  const pictures: Seg[][] = [];
  for (const img of b.images ?? []) {
    if (pictures.length) pictures.push([]);
    for (const row of img.rows) pictures.push(row.map((c) => ({ text: "▀", fg: c.top, bg: c.bottom })));
    pictures.push([{ text: `${I.image} ${img.width}×${img.height}`, fg: t.dim }]);
  }
  if (pictures.length && lines.length) pictures.push([]);
  const quote = b.reply ? quoteLines(b.reply, maxInner, t) : [];
  const body = [...(quote.length ? [...quote, []] : []), ...pictures, ...lines];
  const inner = Math.max(4, ...body.map(segsWidth));
  const w = inner + PAD * 2;
  const meta: Seg[] = [
    { text: "você", fg: t.blue, bold: true },
    ...(b.aside ? [{ text: " · à parte", fg: t.yellow }] : []),
    ...(b.at ? [{ text: ` · ${hhmm(b.at)}`, fg: t.dim }] : []),
    { text: " " },
    ...(on ? [{ text: `${I.reply} responder`, fg: t.accent, action: `reply:${b.id}` }] : []),
  ];
  return tagMessage(
    [
      {
        segs: [{ text: " ".repeat(Math.max(0, cols - segsWidth(meta))) }, ...meta],
        action,
        bg: on ? t.selected : undefined,
      },
      ...bubble(
        body.map((segs) => ({ segs, bg: on ? t.selected : undefined })),
        w,
        t.bubbleUser,
        Math.max(0, cols - w),
      ),
    ],
    action,
  );
}

function claudeBubble(blocks: Block[], ctx: Ctx, w: number, aside = false): Row[] {
  const { t } = ctx;
  const inner = w - PAD * 2;
  const innerCtx: Ctx = { ...ctx, cols: inner };
  const content: Row[] = [];
  let prev: string | undefined;
  const add = (b: Block, c: Ctx = innerCtx) => {
    const kind: string = b.kind === "tool" ? "tool" : "text";
    if (content.length > 0 && (kind !== prev || prev === "diff")) content.push(blankRow());
    content.push(...blockRows(b, c));
    prev = b.kind === "tool" && b.diff ? "diff" : kind;
  };

  // Clean mode: everything up to the last tool call (tools and the "now I will…"
  // messages between them) folds into one line; only the final answer shows.
  const lastTool = ctx.details ? -1 : blocks.findLastIndex((b) => b.kind === "tool");
  if (lastTool >= 0) {
    const folded = blocks.slice(0, lastTool + 1);
    const action = `group:${folded[0]!.id}`;
    const open = ctx.expanded.has(action);
    content.push(groupRow(folded, action, open, innerCtx));
    prev = "tool";
    if (open) {
      for (const b of folded) add(b, { ...innerCtx, t: b.kind === "text" ? dimTheme(t) : t });
    } else {
      // The diff of an edit waiting for permission is what the user has to judge.
      const pending = folded.find((b): b is ToolBlock => b.kind === "tool" && b.id === ctx.waiting && !!b.diff);
      if (pending?.diff) {
        const ce = ctx.codeEdit;
        if (ce && ce.target.kind === "perm" && ce.target.toolId === pending.id)
          content.push(...codeEditorRows(ce, innerCtx.cols, t, saveLabel(ce)));
        else content.push(...diffRows(pending.diff, innerCtx, "cedit:perm"));
        prev = "diff";
      }
    }
    for (const b of blocks.slice(lastTool + 1)) add(b);
  } else {
    for (const b of blocks) add(b);
  }
  if (content.length === 0) content.push({ segs: [{ text: `${ctx.frame} pensando…`, fg: t.dim }] });

  const first = blocks[0]!;
  const at = blocks.map((b) => (b.kind === "text" ? b.at : b.kind === "tool" && b.startedAt ? b.startedAt : undefined)).find(Boolean);
  const agent = blocks.map((b) => (b.kind === "text" || b.kind === "tool" ? b.agent : undefined)).find(Boolean);
  const model = blocks.map((b) => (b.kind === "text" || b.kind === "tool" ? b.model : undefined)).find(Boolean);
  const tag = model ? ` · ${shortModel(model)}` : "";
  const left: Seg[] = agent
    ? [{ text: ` ${I[agent]} `, fg: t.text }, { text: `${agent}${tag}`, fg: t.text, bold: true }]
    : [{ text: " ✻ ", fg: t.accent }, { text: `claude${tag}`, fg: t.accent, bold: true }];
  if (at) left.push({ text: ` · ${hhmm(at)}`, fg: t.dim });
  if (aside) left.push({ text: " · à parte", fg: t.yellow });
  const right: Seg[] = [];
  const edits = blocks.filter((b): b is ToolBlock => b.kind === "tool" && b.status === "ok" && b.snapshot?.after !== undefined);
  if (edits.length) {
    const files = new Set(edits.map((b) => b.snapshot!.path)).size;
    if (edits.every((b) => b.undone)) right.push({ text: `${I.undo} desfeito`, fg: t.dim }, { text: "   " });
    else
      right.push(
        { text: `${I.undo} desfazer${files > 1 ? ` (${files} arquivos)` : ""}`, fg: t.yellow, action: `undo:${first.id}` },
        { text: "   " },
      );
  }
  const gap = Math.max(1, w - segsWidth(left) - segsWidth(right));
  return [{ segs: [...left, { text: " ".repeat(gap) }, ...right] }, ...bubble(content, w, t.bubbleClaude, 0)];
}

/** One line standing for a run of tool calls: "▸ 8 ações · Read ×5 · Bash ×3        ✓ 12.4s". */
function groupRow(blocks: Block[], action: string, open: boolean, ctx: Ctx): Row {
  const { t } = ctx;
  const tools = blocks.filter((b): b is ToolBlock => b.kind === "tool");
  const counts = new Map<string, number>();
  for (const b of tools) {
    const label = isDeepseekTool(b.name) ? `⇄ DeepSeek ${deepseekToolLabel(b.name)}` : b.name;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const summary = [...counts].map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)).join(" · ");
  const running = tools.find((b) => b.status === "running");
  const errors = tools.filter((b) => b.status === "error").length;
  const denied = tools.filter((b) => b.status === "denied").length;
  const selected = ctx.selected === action;

  let meta: Seg[];
  if (running && running.id === ctx.waiting) meta = rightMeta(`${I.alert} aguardando permissão`, t.yellow);
  else if (running && isDeepseekTool(running.name)) meta = rightMeta(`${ctx.frame} DeepSeek trabalhando…`, t.green);
  else if (running) meta = rightMeta(`${ctx.frame} ${running.name}…`, t.yellow);
  else {
    const started = tools.map((b) => b.startedAt).filter((n) => n > 0);
    const ended = tools.map((b) => (b.startedAt > 0 && b.durationMs !== undefined ? b.startedAt + b.durationMs : 0));
    const secs = started.length ? (Math.max(...ended) - Math.min(...started)) / 1000 : 0;
    const parts = [errors ? `${I.error} ${errors} erro${errors > 1 ? "s" : ""}` : "", denied ? `⊘ ${denied} negada${denied > 1 ? "s" : ""}` : ""]
      .filter(Boolean)
      .join(" · ");
    const done = secs > 0 ? `${I.check} ${secs.toFixed(1)}s` : I.check;
    meta = rightMeta(parts ? `${parts} · ${done}` : done, errors || denied ? t.red : t.green);
  }
  const n = tools.length;
  return alignRight(
    {
      action,
      bg: selected ? t.selected : t.toolBg,
      segs: [
        { text: open ? " ▾ " : " ▸ ", fg: selected ? t.accent : t.purple },
        { text: `${n} ${n === 1 ? "ação" : "ações"}`, fg: t.purple },
        { text: "   " },
        { text: summary, fg: t.dim },
        ...meta,
      ],
    },
    ctx.cols,
  );
}

function dimTheme(t: Theme): Theme {
  return { ...t, text: t.dim, white: t.dim };
}

function statusText(tab: Tab): string | undefined {
  if (tab.permission) return "aguardando sua decisão…";
  if (!tab.busy) return tab.queue.length ? `${tab.queue.length} mensagem(ns) na fila` : undefined;
  const running = [...tab.blocks].reverse().find((b): b is ToolBlock => b.kind === "tool" && b.status === "running");
  const queued = tab.queue.length ? ` · ${tab.queue.length} na fila` : "";
  if (running && !tab.thinking) return `executando ${running.name}…${queued}  (esc para cancelar)`;
  return `pensando…${queued}  (esc para cancelar)`;
}

function blockRows(block: Block, ctx: Ctx): Row[] {
  const animated = block.kind === "tool" && block.status === "running";
  const copied =
    (block.kind === "text" && ctx.copied?.startsWith(`copy:${block.id}:`)) || ctx.copied === `copy:cmd:${block.id}` ? ctx.copied! : "";
  const key = `${ctx.cols}|${ctx.t.name}|${ctx.t.text}|${ctx.selected === `tool:${block.id}`}|${ctx.selected === `msg:${block.id}`}|${animated ? ctx.frame : ""}|${ctx.waiting === block.id}|${copied}|${previewVersion()}|${ctx.imageRoots.join(":")}`;
  if (editsBlock(block, ctx)) return renderBlock(block, ctx);
  const hit = cache.get(block);
  if (hit && hit.key === key) return hit.rows;
  const rows = renderBlock(block, ctx);
  cache.set(block, { key, rows });
  return rows;
}

function editsBlock(block: Block, ctx: Ctx): boolean {
  const target = ctx.codeEdit?.target;
  if (!target) return false;
  return target.kind === "block" ? target.blockId === block.id : target.toolId === block.id;
}

function saveLabel(ce: CodeEdit): string {
  return ce.target.kind === "perm" ? "salvar e permitir" : ce.target.kind === "applied" ? "salvar no arquivo" : "salvar";
}

/** Code locations (`src/x.ts:42`) become clickable links that preview the code. */
function linkRows(rows: Row[], ctx: Ctx): Row[] {
  return rows.map((r) => ({ ...r, segs: linkify(r.segs, ctx.cwd, ctx.t.blue) }));
}

function renderBlock(block: Block, ctx: Ctx): Row[] {
  const { t, cols } = ctx;
  switch (block.kind) {
    case "user":
      return wrapRows([{ text: sanitize(block.text), fg: t.text }], cols);
    case "text": {
      const action = `msg:${block.id}`;
      const on = ctx.selected === action;
      return linkRows(
        markdownRows(block.text, cols, t, {
          id: block.id,
          copied: ctx.copied,
          edited: block.edited,
          imageRoots: ctx.imageRoots,
          editing:
            ctx.codeEdit?.target.kind === "block" && ctx.codeEdit.target.blockId === block.id
              ? { n: ctx.codeEdit.target.n, rows: codeEditorRows(ctx.codeEdit, cols, t, saveLabel(ctx.codeEdit)) }
              : undefined,
        }),
        ctx,
      ).map((r, i) => ({
        ...r,
        action: r.action ?? action,
        bg: on ? t.selected : r.bg,
        segs:
          on && i === 0
            ? [{ text: `${I.reply} `, fg: t.accent, bold: true, action: `reply:${block.id}` }, ...r.segs]
            : r.segs,
      }));
    }
    case "notice": {
      const color = block.tone === "error" ? t.red : t.dim;
      return wrapRows([{ text: sanitize(block.text), fg: color }], cols, {
        first: [{ text: block.tone === "error" ? ` ${I.error} ` : " • ", fg: color }],
      });
    }
    case "shell": {
      const rows: Row[] = [
        {
          segs: [
            { text: " ! ", fg: t.yellow, bold: true },
            { text: block.command, fg: t.text },
            ...rightMeta(block.exitCode === 0 ? I.check : `${I.error} ${block.exitCode}`, block.exitCode === 0 ? t.green : t.red),
            ...copyCommand(block.id, block.command, ctx),
          ],
          bg: t.toolBg,
        },
      ];
      rows.push(...outputRows(block.output, ctx, 20));
      return rows.map((r) => alignRight(r, cols));
    }
    case "tool":
      return toolRows(block, ctx);
    case "flow":
      return flowRows(block, ctx);
  }
}

// ------------------------------------------------------- orchestration

function flowRows(b: FlowBlock, ctx: Ctx): Row[] {
  const { t, cols } = ctx;
  const bg = t.toolBg;
  const stateLabel: Record<FlowBlock["state"], [string, string]> = {
    ask: ["aguardando você", t.yellow],
    running: ["rodando…", t.accent],
    done: [`${I.check} concluída`, t.green],
    failed: [`${I.error} parou com erro`, t.red],
    skipped: ["pulada", t.dim],
  };
  const [label, color] = stateLabel[b.state];
  const rows: Row[] = [
    alignRight(
      {
        segs: [
          { text: ` ${I.tools} `, fg: t.purple, bold: true },
          { text: "orquestração ", fg: t.dim },
          { text: b.name, fg: t.white, bold: true },
          { text: `  ·  ${b.reason}`, fg: t.dim },
          ...rightMeta(label, color),
        ],
        bg,
      },
      cols,
    ),
  ];
  const icon: Record<FlowStep["status"], [string, string]> = {
    pending: [I.todo, t.dim],
    running: [I.progress, t.yellow],
    ok: [I.done, t.green],
    fail: [I.error, t.red],
    skipped: ["–", t.dim],
  };
  for (const step of b.steps) {
    const [ic, fg] = icon[step.status];
    const text: Seg[] = step.shell
      ? [{ text: "$ ", fg: t.yellow }, { text: step.text, fg: step.status === "pending" ? t.text : fg }]
      : [{ text: step.text, fg: step.status === "pending" ? t.text : fg, italic: true }];
    rows.push(...wrapRows(text, cols - 2, { first: [{ text: `   ${ic} `, fg }], rest: [{ text: "     " }] }).map((r) => ({ ...r, bg })));
    if (step.status === "fail" && step.output) rows.push(...outputRows(step.output.split("\n").slice(-12).join("\n"), ctx, 12));
  }
  const buttons: Seg[] = [];
  if (b.state === "ask") {
    buttons.push(
      { text: " ▶ rodar ", fg: t.bg, bg: t.green, bold: true, action: `flow:run:${b.id}` },
      { text: "  " },
      { text: " pular ", fg: t.text, bg: t.line, action: `flow:skip:${b.id}` },
    );
  } else if (b.state === "failed") {
    buttons.push({ text: " ↻ rodar de novo do passo que falhou ", fg: t.bg, bg: t.yellow, bold: true, action: `flow:retry:${b.id}` });
  }
  if (buttons.length) rows.push({ segs: [{ text: "   " }, ...buttons], bg });
  return rows;
}

// ---------------------------------------------------------------- tools

function toolRows(b: ToolBlock, ctx: Ctx): Row[] {
  const { t, cols } = ctx;
  const selected = ctx.selected === `tool:${b.id}`;
  const bg = selected ? t.selected : t.toolBg;
  const arrow = b.expanded ? "▾" : "▸";
  const header: Row = {
    action: `tool:${b.id}`,
    segs: [
      { text: ` ${arrow} `, fg: selected ? t.accent : t.purple },
      ...(isDeepseekTool(b.name)
        ? [{ text: `⇄ DeepSeek · ${deepseekToolLabel(b.name)}`, fg: t.green, bold: true }]
        : [{ text: b.name, fg: t.purple }]),
      { text: "  " },
      { text: toolSummary(b, ctx.cwd), fg: t.text },
      ...toolMeta(b, ctx),
      ...(b.name === "Bash" && typeof b.input.command === "string" ? copyCommand(b.id, b.input.command, ctx) : []),
    ],
    bg,
  };
  const rows: Row[] = [alignRight(header, cols)];
  if (b.expanded) {
    if (b.name === "Bash" && typeof b.input.description === "string") {
      rows.push({ segs: [{ text: `   ${b.input.description}`, fg: t.dim, italic: true }], bg: t.codeBg });
    }
    rows.push(...outputRows(b.result ?? JSON.stringify(b.input, null, 2), ctx, 40));
  }
  const ce = ctx.codeEdit;
  if (ce && ce.target.kind !== "block" && ce.target.toolId === b.id) {
    rows.push(...codeEditorRows(ce, cols, t, saveLabel(ce)));
    return rows;
  }
  if (b.diff) rows.push(...diffRows(b.diff, ctx, editAction(b, ctx)));
  return rows;
}

function toolSummary(b: ToolBlock, cwd: string): string {
  const i = b.input;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const path = (v: unknown) => {
    const p = str(v);
    if (!p || !isAbsolute(p)) return p;
    const rel = relative(cwd, p);
    return rel.startsWith("..") ? p : rel;
  };
  switch (b.name) {
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
      return path(i.file_path);
    case "NotebookEdit":
      return path(i.notebook_path);
    case "Bash":
      return str(i.command).split("\n")[0] ?? "";
    case "Grep":
      return `"${str(i.pattern)}"${i.path ? ` em ${path(i.path)}` : ""}`;
    case "Glob":
      return str(i.pattern);
    case "WebFetch":
      return str(i.url);
    case "WebSearch":
      return str(i.query);
    case "Task":
    case "Agent":
      return str(i.description);
    case "TodoWrite":
      return `${Array.isArray(i.todos) ? i.todos.length : 0} tarefas`;
  }
  const first = Object.values(i).find((v) => typeof v === "string");
  return sanitize(str(first)).split("\n")[0] ?? "";
}

/** Calls the orchestrator makes through the deepseek MCP: the work is being done by DeepSeek, not by Claude. */
const isDeepseekTool = (name: string) => name.startsWith("mcp__deepseek__");

const DEEPSEEK_LABELS: Record<string, string> = {
  resumir_documentar: "documentando",
  extrair: "extraindo",
  delegar_codigo: "escrevendo código",
  aplicar_delegacao: "aplicando patch",
  descartar_delegacao: "descartando patch",
};
const deepseekToolLabel = (name: string) => DEEPSEEK_LABELS[name.slice("mcp__deepseek__".length)] ?? name.slice("mcp__deepseek__".length);

function toolMeta(b: ToolBlock, ctx: Ctx): Seg[] {
  const { t } = ctx;
  if (b.status === "running" && ctx.waiting === b.id) return rightMeta(`${I.alert} aguardando permissão`, t.yellow);
  if (b.status === "running") return rightMeta(isDeepseekTool(b.name) ? `${ctx.frame} DeepSeek trabalhando…` : `${ctx.frame} executando`, isDeepseekTool(b.name) ? t.green : t.yellow);
  if (b.status === "denied") return rightMeta("⊘ negado", t.red);
  if (b.status === "error") return rightMeta(`${I.error} erro · ⏎ ${b.expanded ? "recolher" : "expandir"}`, t.red);
  const hint = b.expanded ? "⏎ recolher" : "⏎ expandir";
  if (b.name === "Read" && b.result) {
    const lines = b.result.replace(/\n$/, "").split("\n").length;
    return rightMeta(`${lines} linhas · ${hint}`, t.dim);
  }
  if (b.durationMs !== undefined && b.startedAt > 0) {
    return rightMeta(`${I.check} ${(b.durationMs / 1000).toFixed(1)}s`, t.green);
  }
  return rightMeta(`${I.check} · ${hint}`, t.green);
}

/** Marker segment: alignRight() moves everything after it to the right edge. */
const RIGHT = "\u0000right";

function rightMeta(text: string, fg: string): Seg[] {
  return [{ text: RIGHT }, { text: `${text} `, fg }];
}

function alignRight(row: Row, cols: number): Row {
  const idx = row.segs.findIndex((s) => s.text === RIGHT);
  if (idx < 0) return row;
  const right = row.segs.slice(idx + 1);
  const rw = segsWidth(right);
  const left = fit(row.segs.slice(0, idx), Math.max(0, cols - rw - 1), row.bg);
  return { ...row, segs: [...left, { text: " " }, ...right] };
}

function outputRows(text: string, ctx: Ctx, max: number): Row[] {
  const { t, cols } = ctx;
  const lines = sanitize(text).replace(/\n+$/, "").split("\n");
  const shown = lines.slice(0, max);
  const rows = shown.flatMap((line) =>
    wrapRows([{ text: line || " ", fg: t.dim }], cols, { first: [{ text: "   " }], rest: [{ text: "   " }], bg: t.codeBg }),
  );
  if (lines.length > max) {
    rows.push({ segs: [{ text: `   … +${lines.length - max} linhas`, fg: t.dim, italic: true }], bg: t.codeBg });
  }
  return linkRows(rows, ctx);
}

/** The "✎ editar" action on a diff: before permission, or after the edit ran. */
function editAction(b: ToolBlock, ctx: Ctx): string | undefined {
  if (b.name !== "Edit" && b.name !== "Write") return undefined;
  if (ctx.waiting === b.id) return "cedit:perm";
  if (b.status === "ok" && !b.undone) return `cedit:tool:${b.id}`;
  return undefined;
}

function diffRows(d: DiffInfo, ctx: Ctx, edit?: string): Row[] {
  const { t, cols } = ctx;
  const last = d.startLine + Math.max(d.removed.length, d.added.length) + 1;
  const numW = Math.max(3, String(last).length);
  const num = (n: number | undefined) =>
    n === undefined || d.startLine === 0 ? " ".repeat(numW) : String(n).padStart(numW);
  const line = (sign: string, n: number | undefined, text: string, fg: string, bg: string): Row => ({
    segs: fit([{ text: ` ${sign} ${num(n)}   `, fg }, { text: sanitize(text), fg }], cols, bg),
    bg,
  });

  const shown = isAbsolute(d.file) && !relative(ctx.cwd, d.file).startsWith("..") ? relative(ctx.cwd, d.file) : d.file;
  const head: Seg[] = [{ text: ` ${shown}`, fg: t.dim }];
  if (edit) {
    const label = edit === "cedit:perm" ? `${I.edit} editar antes de aplicar ` : `${I.edit} editar `;
    head.push({ text: " ".repeat(Math.max(1, cols - segsWidth(head) - width(label))) }, { text: label, fg: t.blue, action: edit });
  }
  const rows: Row[] = [{ segs: head, bg: t.codeBg }];
  if (d.before !== undefined) rows.push(line(" ", d.startLine - 1, d.before, t.dim, t.codeBg));
  d.removed.forEach((l, i) => rows.push(line("-", d.startLine + i, l, t.red, t.delBg)));
  d.added.forEach((l, i) => rows.push(line("+", d.startLine + i, l, t.green, t.addBg)));
  if (d.hidden > 0) rows.push({ segs: [{ text: `   … +${d.hidden} linhas`, fg: t.dim, italic: true }], bg: t.codeBg });
  if (d.after !== undefined) {
    rows.push(line(" ", d.startLine + d.removed.length, d.after, t.dim, t.codeBg));
  }
  return rows;
}

// ---------------------------------------------------------- permission

function permissionRows(p: Permission, ctx: Ctx): Row[] {
  const { t, cols } = ctx;
  const inner = cols - 4;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const file = str(p.input.file_path);
  const shownFile = file && isAbsolute(file) && !relative(ctx.cwd, file).startsWith("..") ? relative(ctx.cwd, file) : file;
  const title =
    p.toolName === "Edit" || p.toolName === "Write" || p.toolName === "MultiEdit"
      ? `Permitir edição em ${shownFile}?`
      : p.toolName === "Bash"
        ? "Permitir este comando?"
        : `Permitir ${p.toolName}?`;

  const body: Row[] = [...wrapRows([{ text: `${I.alert} ${title}`, fg: t.yellow, bold: true }], inner)];
  const ce = ctx.codeEdit;
  if (ce?.target.kind === "perm" && p.toolName !== "Edit" && p.toolName !== "Write") {
    body.push(...codeEditorRows(ce, inner, t, "salvar e permitir"));
  } else if (p.toolName === "Bash") {
    body.push(
      ...wrapRows([{ text: str(p.input.command), fg: t.white }], inner, { first: [{ text: "$ ", fg: t.dim }] }),
    );
  } else if (p.toolName !== "Edit" && p.toolName !== "Write" && p.description) {
    body.push(...wrapRows([{ text: p.description, fg: t.text }], inner));
  }
  if (ce?.target.kind === "perm") {
    body.push({
      segs: [{ text: "editando · ", fg: t.dim }, { text: "ctrl+s", fg: t.green, bold: true }, { text: " salva e permite · ", fg: t.dim }, { text: "esc", fg: t.red, bold: true }, { text: " volta", fg: t.dim }],
    });
  } else body.push({
    segs: [
      ...key("s", "sim", t.green, t),
      ...key("S", "sempre nesta sessão", t.green, t),
      ...key("n", "não", t.red, t),
      ...key("e", "editar antes", t.blue, t),
    ],
  });

  // Edge rows keep the page background: the box line is drawn mid-cell.
  const edge = (l: string, r: string): Row => ({
    segs: [{ text: l + "─".repeat(Math.max(0, cols - 2)) + r, fg: t.yellow }],
  });
  return [
    edge("╭", "╮"),
    ...body.map((r) => ({
      segs: [{ text: "│ ", fg: t.yellow }, ...fit(r.segs, inner), { text: " │", fg: t.yellow }],
    })),
    edge("╰", "╯"),
  ];
}

function key(k: string, label: string, color: string, t: Theme): Seg[] {
  const action = `perm:${k}`;
  return [
    { text: "[", fg: t.text, action },
    { text: k, fg: color, bold: true, action },
    { text: `] ${label}`, fg: t.text, action },
    { text: "   " },
  ];
}

// ------------------------------------------------------------- welcome

function welcomeRows(tab: Tab, ctx: Ctx): Row[] {
  const { t, cols } = ctx;
  const center = (segs: Seg[]): Row => {
    const pad = Math.max(0, Math.floor((cols - segsWidth(segs)) / 2));
    return { segs: [{ text: " ".repeat(pad) }, ...segs] };
  };
  return [
    blankRow(),
    ...lumeRows(ctx.tick ?? 0, cols - 4).map((segs) => center(segs)),
    center([{ text: tab.cwd, fg: t.dim }]),
    blankRow(),
    center([{ text: "Escreva uma mensagem e tecle ⏎ para começar.", fg: t.text }]),
    center([
      { text: "@", fg: t.accent },
      { text: " arquivo   ", fg: t.dim },
      { text: "/", fg: t.accent },
      { text: " comando   ", fg: t.dim },
      { text: "!", fg: t.accent },
      { text: " shell   ", fg: t.dim },
      { text: "^k", fg: t.accent },
      { text: " paleta   ", fg: t.dim },
      { text: "F1", fg: t.accent },
      { text: " ajuda", fg: t.dim },
    ]),
    blankRow(),
    blankRow(),
  ].map((r) => ({ ...r, segs: r.segs.filter((s) => width(s.text) > 0) }));
}
