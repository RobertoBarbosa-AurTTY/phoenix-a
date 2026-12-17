/**
 * Overlay rendering: one entry point that picks the renderer for the open
 * overlay. Keys for overlays are in `input/overlayKeys.ts`, clicks in
 * `input/actions.ts`.
 *
 * To add an overlay: add its variant to `Overlay` (app/types.ts), a renderer
 * here, its keys in overlayKeys.ts and any click actions in actions.ts.
 */
import type { Row } from "../../text/segments.js";
import type { Overlay } from "../app/types.js";
import { agentsRows } from "./agents.js";
import type { OverlayContext } from "./context.js";
import { fileEditorRows } from "./fileEditor.js";
import { flowsRows } from "./flows.js";
import { modelsRows } from "./models.js";
import { notaEditRows, notasRows } from "./notas.js";
import { historicoRows } from "./historico.js";
import { painelRows } from "./painel.js";
import { helpRows, paletteRows, promptRows, restartRows } from "./simple.js";
import { sourceRows } from "./source.js";
import { ticketsRows } from "./tickets.js";

export type { OverlayContext } from "./context.js";
export { ticketsShown } from "./tickets.js";

export function overlayRows(o: Overlay, ctx: OverlayContext): Row[] {
  switch (o.kind) {
    case "source":
      return sourceRows(o.path, o.line, ctx);
    case "agent-edit":
      return fileEditorRows(o, ctx);
    case "notas":
      return notasRows(o, ctx);
    case "nota-edit":
      return notaEditRows(o, ctx);
    case "flows":
      return flowsRows(o.index, ctx);
    case "tickets":
      return ticketsRows(o.index, o.all, ctx);
    case "agents":
      return agentsRows(o.index, ctx);
    case "models":
      return modelsRows(o.index, ctx);
    case "palette":
      return paletteRows(o, ctx);
    case "prompt":
      return promptRows(o, ctx);
    case "restart":
      return restartRows(o, ctx);
    case "painel":
      return painelRows(o.data, ctx);
    case "historico":
      return historicoRows(o.data, o.scroll, ctx);
    case "help":
      return helpRows(ctx);
  }
}
