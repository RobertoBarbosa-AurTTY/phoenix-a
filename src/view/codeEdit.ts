import { highlight } from "../text/highlight.js";
import { I } from "../ui/icons.js";
import { type Row, type Seg, fit, sanitize, segsWidth } from "../text/segments.js";
import type { Theme } from "../theme.js";
import type { Editor } from "../ui/editor.js";

/** What an inline code edit changes. */
export type CodeTarget =
  /** The Edit/Write/Bash Claude is asking permission for. */
  | { kind: "perm"; toolId: string }
  /** An Edit/Write that already ran: saving rewrites that part of the file. */
  | { kind: "applied"; toolId: string }
  /** Code block `n` of a reply: saving rewrites the reply and tells Claude. */
  | { kind: "block"; blockId: string; n: number };

export interface CodeEdit {
  target: CodeTarget;
  editor: Editor;
  lang: string;
  label: string;
  original: string;
}

export function sameTarget(a: CodeTarget | undefined, b: CodeTarget): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "block" && b.kind === "block") return a.blockId === b.blockId && a.n === b.n;
  return (a as { toolId: string }).toolId === (b as { toolId: string }).toolId;
}

export function langOf(path: string): string {
  const ext = path.match(/\.([\w]+)$/)?.[1] ?? "";
  return ext === "tsx" || ext === "mts" || ext === "cts" ? "ts" : ext;
}

/**
 * The editor drawn inside the bubble. Every text segment carries
 * `ce:pos:<line>:<col>` so a click puts the cursor where you clicked.
 */
export function codeEditorRows(ce: Omit<CodeEdit, "target">, cols: number, t: Theme, saveLabel: string): Row[] {
  const lines = ce.editor.value.split("\n");
  const before = ce.editor.value.slice(0, ce.editor.cursor);
  const curLine = before.split("\n").length - 1;
  const curCol = before.length - before.lastIndexOf("\n") - 1;
  const numW = Math.max(3, String(lines.length).length);
  const gutter = numW + 3;
  const room = Math.max(8, cols - gutter - 1);
  // Horizontal scroll so the cursor never leaves the box.
  const hscroll = Math.max(0, curCol - room + 4);
  const changed = ce.editor.value !== ce.original;

  const head: Seg[] = [
    { text: ` ${I.edit} `, fg: t.yellow, bold: true },
    { text: `editando ${ce.label}`, fg: t.white },
    ...(changed ? [{ text: "  ● alterado", fg: t.yellow }] : []),
  ];
  const buttons: Seg[] = [
    { text: ` ${I.save} ${saveLabel} `, fg: t.bg, bg: changed ? t.green : t.dim, bold: true, action: "ce:save" },
    { text: "  " },
    { text: "esc cancelar ", fg: t.dim, action: "ce:cancel" },
  ];
  const gap = Math.max(1, cols - segsWidth(head) - segsWidth(buttons));
  const rows: Row[] = [
    { segs: [...head, { text: " ".repeat(gap) }, ...buttons].map((x) => ({ ...x, bg: x.bg ?? t.toolBg })), bg: t.toolBg },
  ];

  lines.forEach((raw, i) => {
    const line = sanitize(raw);
    const active = i === curLine;
    const bg = active ? t.selected : t.codeBg;
    const visible = line.slice(hscroll, hscroll + room);
    const segs: Seg[] = [
      { text: `${String(i + 1).padStart(numW)} ${active ? "▎" : " "} `, fg: active ? t.accent : t.dim, action: `ce:pos:${i}:${hscroll}` },
    ];
    let col = hscroll;
    for (const s of visible ? highlight(visible, ce.lang, t) : []) {
      const startCol = col;
      col += s.text.length;
      if (active && curCol >= startCol && curCol < col) {
        const k = curCol - startCol;
        if (k > 0) segs.push({ ...s, text: s.text.slice(0, k), action: `ce:pos:${i}:${startCol}` });
        segs.push({ ...s, text: s.text[k]!, fg: t.bg, bg: t.accent, action: `ce:pos:${i}:${curCol}` });
        if (k + 1 < s.text.length) segs.push({ ...s, text: s.text.slice(k + 1), action: `ce:pos:${i}:${curCol + 1}` });
      } else segs.push({ ...s, action: `ce:pos:${i}:${startCol}` });
    }
    if (active && curCol >= col) segs.push({ text: " ", bg: t.accent, action: `ce:pos:${i}:${col}` });
    const used = segsWidth(segs);
    segs.push({ text: " ".repeat(Math.max(0, cols - used)), action: `ce:eol:${i}` });
    rows.push({ segs: fit(segs, cols, bg).map((x) => ({ ...x, bg: x.bg ?? bg })), bg });
  });

  rows.push({
    segs: [
      {
        text: " ⏎ nova linha · tab indenta · clique posiciona o cursor · ctrl+s salva",
        fg: t.dim,
        italic: true,
        bg: t.codeBg,
      },
      { text: " ".repeat(Math.max(0, cols - 72)), bg: t.codeBg },
    ],
    bg: t.codeBg,
  });
  return rows;
}

/** Replaces the body of fenced code block `n` in a Markdown reply. */
export function replaceCodeBlock(source: string, n: number, code: string): string {
  const lines = source.split("\n");
  let index = 0;
  for (let i = 0; i < lines.length; i++) {
    const fence = lines[i]!.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (!fence) continue;
    const lang = (fence[2] ?? "").toLowerCase();
    let j = i + 1;
    while (j < lines.length && !lines[j]!.trimStart().startsWith(fence[1]!)) j++;
    const special = ["chart", "bar", "bars", "grafico", "gráfico", "progress", "progresso"].includes(lang);
    if (!special) {
      if (index === n) return [...lines.slice(0, i + 1), code, ...lines.slice(j)].join("\n");
      index++;
    }
    i = j;
  }
  return source;
}

/** Code and language of fenced block `n`. */
export function codeBlockAt(source: string, n: number): { code: string; lang: string } | undefined {
  const lines = source.split("\n");
  let index = 0;
  for (let i = 0; i < lines.length; i++) {
    const fence = lines[i]!.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (!fence) continue;
    const lang = (fence[2] ?? "").toLowerCase();
    let j = i + 1;
    while (j < lines.length && !lines[j]!.trimStart().startsWith(fence[1]!)) j++;
    const special = ["chart", "bar", "bars", "grafico", "gráfico", "progress", "progresso"].includes(lang);
    if (!special) {
      if (index === n) return { code: lines.slice(i + 1, j).join("\n"), lang };
      index++;
    }
    i = j;
  }
  return undefined;
}
