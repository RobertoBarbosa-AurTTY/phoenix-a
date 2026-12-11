import type { Theme } from "../theme.js";
import { I } from "../ui/icons.js";
import { highlight } from "./highlight.js";
import { type Row, type Seg, blankRow, sanitize, segsWidth, wrapRows } from "./segments.js";
import { CALLOUTS, boxTableRows, chartBlockRows, progressBlockRows, shareRow, usageRows } from "./widgets.js";

/** Text behind each "copy" button, by action id. Filled while rendering. */
export const copyStore = new Map<string, string>();

export interface MarkdownOptions {
  /** Prefix for copy-button ids; without it code blocks get no button. */
  id?: string;
  /** Action id currently showing "copied" feedback. */
  copied?: string;
  /** Code block `n` is being edited: draw these rows in its place. */
  editing?: { n: number; rows: Row[] };
  /** Code blocks the user changed. */
  edited?: number[];
}

/** Renders the subset of Markdown Claude usually writes into terminal rows. */
export function markdownRows(source: string, cols: number, t: Theme, opts: MarkdownOptions = {}): Row[] {
  const rows: Row[] = [];
  let codeIndex = 0;
  const lines = sanitize(source).split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      const close = fence[1]!;
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(close)) code.push(lines[i++]!);
      i++;
      const lang = (fence[2] ?? "").toLowerCase();
      if (["chart", "bar", "bars", "grafico", "gráfico"].includes(lang) || ["progress", "progresso"].includes(lang)) {
        if (rows.length > 0 && rows[rows.length - 1]!.segs.length > 0) rows.push(blankRow());
        rows.push(...(lang.startsWith("prog") ? progressBlockRows(code, cols, t) : chartBlockRows(code, cols, t)));
        if (i < lines.length && lines[i]!.trim()) rows.push(blankRow());
        continue;
      }
      const n = codeIndex++;
      const action = opts.id ? `copy:${opts.id}:${n}` : undefined;
      if (action) copyStore.set(action, code.join("\n"));
      if (rows.length > 0 && rows[rows.length - 1]!.segs.length > 0) rows.push(blankRow());
      if (opts.editing && opts.editing.n === n) rows.push(...opts.editing.rows);
      else
        rows.push(
          ...codeBlockRows(code, fence[2] ?? "", cols, t, action, opts.copied === action, {
            edit: opts.id ? `cedit:block:${opts.id}:${n}` : undefined,
            edited: opts.edited?.includes(n),
          }),
        );
      if (i < lines.length && lines[i]!.trim()) rows.push(blankRow());
      continue;
    }

    if (/^\s*$/.test(line)) {
      if (rows.length > 0 && rows[rows.length - 1]!.segs.length > 0) rows.push(blankRow());
      i++;
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1]!.length;
      if (rows.length > 0 && rows[rows.length - 1]!.segs.length > 0) rows.push(blankRow());
      if (level === 1) {
        const text = inline(heading[2]!, t, { fg: t.accent, bold: true });
        rows.push(...wrapRows(text, cols), { segs: [{ text: "━".repeat(Math.min(cols, segsWidth(text) + 2)), fg: t.accent }] });
      } else if (level === 2) {
        rows.push(...wrapRows(inline(heading[2]!, t, { fg: t.white, bold: true }), cols, { first: [{ text: "▍ ", fg: t.accent }], rest: [{ text: "  " }] }));
      } else {
        rows.push(...wrapRows(inline(heading[2]!, t, { fg: t.white, bold: true }), cols));
      }
      i++;
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      rows.push({ segs: [{ text: "─".repeat(Math.max(1, cols)), fg: t.line }] });
      i++;
      continue;
    }

    const bullet = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      const depth = Math.floor(bullet[1]!.length / 2);
      const marker = /\d/.test(bullet[2]!) ? `${bullet[2]} ` : "• ";
      const pad = "  ".repeat(depth);
      const checkbox = bullet[3]!.match(/^\[([ xX])\]\s+(.*)$/);
      const body = checkbox ? checkbox[2]! : bullet[3]!;
      const mark = checkbox ? (checkbox[1] === " " ? "☐ " : "☑ ") : marker;
      rows.push(
        ...wrapRows(inline(body, t), cols, {
          first: [{ text: pad }, { text: mark, fg: t.accent }],
          rest: [{ text: pad + " ".repeat(mark.length) }],
        }),
      );
      i++;
      continue;
    }

    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i]!.startsWith(">")) quote.push(lines[i++]!.replace(/^>\s?/, ""));
      const kind = quote[0]!.match(/^\[!(\w+)\]\s*(.*)$/);
      const callout = kind ? CALLOUTS[kind[1]!.toUpperCase()] : undefined;
      if (callout) {
        const color = callout.color(t);
        const barSeg: Seg = { text: "▌ ", fg: color };
        rows.push({ segs: [barSeg, { text: `${callout.icon} ${callout.label}`, fg: color, bold: true }], bg: t.toolBg });
        const body = [kind![2]!, ...quote.slice(1)].filter((l, idx) => idx > 0 || l.trim());
        for (const l of body) rows.push(...wrapRows(inline(l, t), cols, { first: [barSeg], rest: [barSeg], bg: t.toolBg }));
      } else {
        for (const l of quote) {
          rows.push(
            ...wrapRows(inline(l, t, { fg: t.dim, italic: true }), cols, {
              first: [{ text: "│ ", fg: t.line }],
              rest: [{ text: "│ ", fg: t.line }],
            }),
          );
        }
      }
      continue;
    }

    if (line.trimStart().startsWith("|")) {
      const table: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith("|")) table.push(lines[i++]!);
      rows.push(...boxTableRows(table, cols, t, (text, header) => inline(text, t, header ? { fg: t.white, bold: true } : {})));
      continue;
    }

    // Claude Code's /usage report: percentages become bars.
    const usage = usageRows(line, cols, t);
    if (usage) {
      if (rows.length > 0 && rows[rows.length - 1]!.segs.length > 0) rows.push(blankRow());
      rows.push(...usage);
      i++;
      continue;
    }
    const share = shareRow(line, cols, t);
    if (share) {
      rows.push(share);
      i++;
      continue;
    }

    rows.push(...wrapRows(inline(line, t), cols));
    i++;
  }

  while (rows.length > 0 && rows[rows.length - 1]!.segs.length === 0) rows.pop();
  return rows;
}

export function codeBlockRows(
  code: string[],
  lang: string,
  cols: number,
  t: Theme,
  action?: string,
  copied?: boolean,
  extra: { edit?: string; edited?: boolean } = {},
): Row[] {
  const rows: Row[] = [];
  const label: Seg[] = [
    { text: ` ${lang || "código"}`, fg: t.dim },
    ...(extra.edited ? [{ text: "  · editado por você", fg: t.yellow }] : []),
  ];
  const button: Seg[] = [
    ...(extra.edit ? [{ text: `${I.edit} editar`, fg: t.blue, action: extra.edit }, { text: "   " }] : []),
    ...(action ? [{ text: copied ? `${I.check} copiado ` : `${I.copy} copiar `, fg: copied ? t.green : t.accent, action }] : []),
  ];
  const gap = Math.max(1, cols - segsWidth(label) - segsWidth(button));
  rows.push({ segs: [...label, { text: " ".repeat(gap) }, ...button], bg: t.toolBg });
  for (const line of code.length ? code : [""]) {
    rows.push(
      ...wrapRows(line ? highlight(line, lang, t) : [{ text: " " }], cols, {
        first: [{ text: " " }],
        rest: [{ text: " " }],
        bg: t.codeBg,
      }),
    );
  }
  return rows;
}

/** Inline Markdown: **bold**, *italic*, `code`, [link](url), ~~strike~~. */
export function inline(text: string, t: Theme, base: Omit<Seg, "text"> = {}): Seg[] {
  const segs: Seg[] = [];
  const style = { fg: t.text, ...base };
  const re = /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\[[^\]]+\]\([^)]+\)|~~[^~]+~~|(?<![\w*])\*[^*\s][^*]*\*(?!\w))/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) segs.push({ ...style, text: text.slice(last, m.index) });
    const tok = m[0];
    if (tok.startsWith("**") || tok.startsWith("__")) segs.push({ ...style, bold: true, fg: base.fg ?? t.white, text: tok.slice(2, -2) });
    else if (tok.startsWith("`")) segs.push({ ...style, fg: t.yellow, text: tok.slice(1, -1) });
    else if (tok.startsWith("[")) segs.push({ ...style, fg: t.blue, underline: true, text: tok.slice(1, tok.indexOf("]")) });
    else if (tok.startsWith("~~")) segs.push({ ...style, strike: true, text: tok.slice(2, -2) });
    else segs.push({ ...style, italic: true, text: tok.slice(1, -1) });
    last = m.index! + tok.length;
  }
  if (last < text.length) segs.push({ ...style, text: text.slice(last) });
  return segs;
}
