/** The notes list (ctrl+p) and the note editor, scrolled to keep the cursor in view. */
import type { Note } from "../../lib/notes.js";
import { type Row, blankRow } from "../../text/segments.js";
import { codeEditorRows } from "../../view/codeEdit.js";
import type { Overlay } from "../app/types.js";
import { boxRows, hint, listRows, paragraph } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

const pad2 = (n: number) => String(n).padStart(2, "0");

/** "17/12 14:05" for the notes list. */
function shortDate(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function notesRows(o: Extract<Overlay, { kind: "notes" }>, ctx: OverlayContext): Row[] {
  const { t, chatH, chatOuterW } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const items = o.list.map((n: Note) => ({ label: n.title, detail: shortDate(n.mtime) }));
  const body: Row[] = [...listRows(items, o.index, inner, t, Math.max(3, chatH - 8), "notapick")];
  if (!o.list.length) body.push(...paragraph("nenhuma nota ainda · n cria a primeira", inner, t.dim));
  body.push(blankRow());
  body.push({ segs: hint(t, [["n", "nova"], ["⏎", "abrir"], ["esc", "fecha"]]) });
  return boxRows("notes", body, chatOuterW, t, boxW);
}

export function noteEditRows(o: Extract<Overlay, { kind: "note-edit" }>, ctx: OverlayContext): Row[] {
  const { t, chatOuterW, chatH } = ctx;
  const boxW = Math.max(40, chatOuterW - 8);
  const inner = boxW - 4;
  const all = codeEditorRows(o.ce, inner, t, "salvar");
  // Header and footer stay; the lines scroll to keep the cursor in view.
  const status = o.busy || o.error ? 1 : 0;
  const room = Math.max(3, chatH - 7 - status);
  const lines = all.slice(1, -1);
  const cur = o.ce.editor.value.slice(0, o.ce.editor.cursor).split("\n").length - 1;
  const top = Math.max(0, Math.min(cur - Math.floor(room / 2), lines.length - room));
  const body: Row[] = [all[0]!, ...lines.slice(top, top + room), all[all.length - 1]!];
  if (o.busy) body.push({ segs: [{ text: "corrigindo…", fg: t.yellow }] });
  else if (o.error) body.push(...paragraph(o.error, inner, t.red));
  body.push({ segs: [{ text: "^s salva · ^r corrige com o Claude · ^z desfaz correção · esc salva e volta", fg: t.dim }] });
  return boxRows(`nota · ${o.title}`, body, chatOuterW, t, boxW);
}
