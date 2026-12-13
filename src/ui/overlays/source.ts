/** The source preview: the code around a stack-trace location, with "mention in chat". */
import { I } from "../icons.js";
import { readLines, shortPath } from "../../lib/sourceRefs.js";
import { highlight } from "../../text/highlight.js";
import { type Row, type Seg, blankRow, fit } from "../../text/segments.js";
import { boxRows } from "../chrome.js";
import type { OverlayContext } from "./context.js";

export function sourceRows(path: string, line: number, ctx: OverlayContext): Row[] {
  const { t, chatW, chatH } = ctx;
  const boxW = Math.min(120, chatW - 2);
  const inner = boxW - 4;
  const lines = readLines(path);
  const around = Math.max(4, Math.floor((chatH - 10) / 2));
  const from = Math.max(1, line - around);
  const to = Math.min(lines.length, line + around);
  const numW = String(to).length;
  const lang = path.match(/\.(\w+)$/)?.[1] ?? "";
  const body: Row[] = [];
  for (let n = from; n <= to; n++) {
    const here = n === line;
    const bg = here ? t.warnBg : t.codeBg;
    const segs: Seg[] = [
      { text: `${here ? "▶" : " "}${String(n).padStart(numW)}  `, fg: here ? t.yellow : t.dim },
      ...highlight(lines[n - 1] ?? "", lang, t),
    ];
    body.push({ segs: fit(segs, inner, bg).map((s) => ({ ...s, bg: s.bg ?? bg })) });
  }
  if (!lines.length) body.push({ segs: [{ text: "não consegui ler o arquivo", fg: t.red }] });
  body.push(blankRow(), {
    segs: [
      { text: ` ${I.chat} mencionar no chat `, fg: t.bg, bg: t.accent, bold: true, action: "srcmention" },
      { text: "   " },
      { text: "⏎ / @ menciona · esc fecha", fg: t.dim },
    ],
  });
  return boxRows(`${shortPath(path, ctx.cwd)}:${line}`, body, chatW, t, boxW);
}
