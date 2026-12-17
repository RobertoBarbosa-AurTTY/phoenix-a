import type { LogStream } from "../lib/logs.js";
import { I } from "../ui/icons.js";
import { linkify } from "../lib/sourceRefs.js";
import { scoreboard } from "../lib/testRunner.js";
import { type Row, type Seg, fit, segsWidth } from "../text/segments.js";
import type { Theme } from "../theme.js";

export interface LogsView {
  errorsOnly: boolean;
  selected?: number;
  /** Lines scrolled up from the end; 0 follows the tail. */
  scroll: number;
  focused: boolean;
}

/** Indexes of the lines shown with the current filter. */
export function shownLines(stream: LogStream, errorsOnly: boolean): number[] {
  const out: number[] = [];
  stream.lines.forEach((l, i) => {
    if (!errorsOnly || l.level === "error" || l.level === "stack" || l.level === "warn") out.push(i);
  });
  return out;
}

export function logsRows(stream: LogStream, view: LogsView, cols: number, height: number, cwd: string, t: Theme): Row[] {
  const shown = shownLines(stream, view.errorsOnly);
  const errors = stream.lines.filter((l) => l.level === "error").length;
  const score = stream.testes ? scoreboard(stream.lines.map((l) => l.text)) : undefined;
  const head: Seg[] = [
    { text: ` ${I.console} ${stream.testes ? "testes" : "logs"} `, fg: view.focused ? t.accent : t.white, bold: true },
    ...(stream.testes
      ? score
        ? [{ text: `✓ ${score.pass} `, fg: t.green, bold: true }, { text: `✗ ${score.fail}  `, fg: score.fail ? t.red : t.dim, bold: true }]
        : [{ text: stream.live ? "rodando…  " : "sem scoreboard  ", fg: t.yellow }]
      : []),
    { text: stream.spec, fg: t.text },
    { text: stream.live ? "  ● ao vivo" : "  ○ parado", fg: stream.live ? t.green : t.dim },
    { text: `  ${stream.lines.length} linhas`, fg: t.dim },
    ...(errors && !stream.testes ? [{ text: ` · ${I.error} ${errors} erros`, fg: t.red }] : []),
  ];
  const buttons: Seg[] = [
    { text: view.errorsOnly ? ` ${I.filter} só erros ` : ` ${I.filter} só erros `, fg: view.errorsOnly ? t.yellow : t.dim, action: "logs:errors" },
    { text: " " },
    stream.testes
      ? { text: ` ${I.bug} corrigir `, fg: t.bg, bg: score?.fail ? t.red : t.line, bold: true, action: "logs:fix" }
      : { text: ` ${I.bug} investigar `, fg: t.bg, bg: t.accent, bold: true, action: "logs:investigate" },
    { text: " " },
    { text: ` ${I.trash}`, fg: t.red, action: "logs:clear" }, { text: " limpar ", fg: t.dim, action: "logs:clear" },
    { text: ` ${I.close} `, fg: t.red, bold: true, action: "logs:close" },
  ];
  const gap = Math.max(1, cols - segsWidth(head) - segsWidth(buttons));
  const rows: Row[] = [{ segs: [...head, { text: " ".repeat(gap) }, ...buttons], bg: t.toolBg }];

  const room = Math.max(1, height - 1);
  const end = Math.max(0, shown.length - view.scroll);
  const slice = shown.slice(Math.max(0, end - room), end);
  for (const i of slice) {
    const line = stream.lines[i]!;
    const selected = view.selected === i;
    const bg = selected ? t.selected : t.codeBg;
    const color = line.level === "error" ? t.red : line.level === "warn" ? t.yellow : line.level === "stack" ? t.text : t.dim;
    const mark: Seg = { text: selected ? "▶ " : line.level === "error" ? `${I.error} ` : "  ", fg: selected ? t.accent : color };
    const segs = linkify([mark, { text: line.text || " ", fg: color }], cwd, t.blue);
    rows.push({ segs: fit(segs, cols, bg).map((s) => ({ ...s, bg: s.bg ?? bg })), bg, action: `logs:sel:${i}` });
  }
  if (slice.length === 0) {
    rows.push({
      segs: [{ text: view.errorsOnly ? "  nenhum erro ou aviso ainda" : "  aguardando saída…", fg: t.dim, italic: true }],
      bg: t.codeBg,
    });
  }
  while (rows.length < height) rows.push({ segs: [{ text: " ".repeat(cols), bg: t.codeBg }], bg: t.codeBg });
  return rows.slice(0, height);
}
