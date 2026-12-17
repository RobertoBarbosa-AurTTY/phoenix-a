/** The small overlays: command palette, one-line prompt and the help screen. */
import { type Row, blankRow } from "../../text/segments.js";
import type { Overlay } from "../app/types.js";
import { boxRows, hint, inputRows, listRows, paragraph } from "../chrome.js";
import { type OverlayContext, boxWidths } from "./context.js";

export function paletteRows(o: Extract<Overlay, { kind: "palette" }>, ctx: OverlayContext): Row[] {
  const { t, chatH, chatOuterW, paletteFiltered } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const body: Row[] = [
    { segs: [{ text: "❯ ", fg: t.accent }, { text: o.query, fg: t.white }, { text: "▌", fg: t.accent }] },
    { segs: [{ text: "─".repeat(inner), fg: t.line }] },
    ...listRows(paletteFiltered, o.index, inner, t, Math.max(3, chatH - 8), "palette"),
  ];
  if (!paletteFiltered.length) body.push({ segs: [{ text: "  nada encontrado", fg: t.dim }] });
  return boxRows("comandos", body, chatOuterW, t, boxW);
}

const PROMPT_TITLES: Record<Extract<Overlay, { kind: "prompt" }>["purpose"], string> = {
  "new-tab": "nova aba",
  secret: "segredo",
  "new-agent": "novo agente",
  "new-flow": "nova orquestração",
  "new-ticket": "novo ticket",
  "new-note": "nova nota",
  "ticket-result": "ticket",
  model: "modelo",
  "deepseek-key": "DeepSeek",
  "sandbase-key": "SandBase",
};

export function promptRows(o: Extract<Overlay, { kind: "prompt" }>, ctx: OverlayContext): Row[] {
  const { t, chatOuterW } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const body: Row[] = [
    { segs: [{ text: o.title, fg: t.text }] },
    blankRow(),
    // A secret is typed blind: only dots are drawn.
    ...inputRows({ editor: o.purpose === "secret" || o.purpose === "deepseek-key" || o.purpose === "sandbase-key" ? { ...o.editor, value: "•".repeat(o.editor.value.length) } : o.editor, focused: true, hint: hint(t, [["⏎", "confirma"], ["esc", "cancela"]]), maxLines: 1 }, inner, t),
  ];
  if (o.error) body.push({ segs: [{ text: o.error, fg: t.red }] });
  return boxRows(PROMPT_TITLES[o.purpose], body, chatOuterW, t, boxW);
}

const HELP_KEYS: [string, string][] = [
  ["⏎", "enviar"],
  ["⇧⏎ / alt+⏎", "nova linha"],
  ["esc / ^c", "cancelar resposta"],
  ["tab", "focar entrada → painel → chat"],
  ["⇧tab", "modo AGENTE / CHAT"],
  ["↑ ↓", "histórico (entrada) · navegar (chat)"],
  ["⏎ no chat", "abrir ferramenta · responder a mensagem"],
  ["r no chat", "responder à mensagem selecionada"],
  ["automático", "sessão grande abre outra, com resumo curto"],
  ["canto direito", "contexto / à parte"],
  ["pgup / pgdn", "rolar o chat"],
  ["^n", "nova conversa"],
  ["^d", "consumo de hoje e economia"],
  ["^h", "histórico de hoje: hora e lugar de cada IA"],
  ["/teste", "testes em watch: scoreboard ✓ ✗ e corrigir · sem task, o agente procura"],
  ["alt+1…9", "trocar de aba"],
  ["^k", "paleta de comandos"],
  ["^g", "agentes (foco, analítico, tutor…)"],
  ["^p", "notas: lista, nova e editar"],
  ["/tickets", "demandas: finalizar, cancelar, reabrir"],
  ["/orquestracao", "regras e fluxos para todo agente"],
  ["^b", "mostrar/ocultar painel"],
  ["^t", "trocar tema"],
  ["^q", "sair"],
  ["s S n e", "responder pedido de permissão"],
  ["@arquivo", "citar arquivo · /comando · !shell"],
];

export function restartRows(o: Extract<Overlay, { kind: "restart" }>, ctx: OverlayContext): Row[] {
  const { t, chatOuterW, spinner } = ctx;
  const { boxW } = boxWidths(ctx);
  const body: Row[] = [{ segs: [{ text: `${spinner} `, fg: t.accent }, { text: o.msg, fg: t.text }] }];
  return boxRows("atualizando", body, chatOuterW, t, boxW);
}

export function helpRows(ctx: OverlayContext): Row[] {
  const { t, chatOuterW } = ctx;
  const { boxW, inner } = boxWidths(ctx);
  const body: Row[] = HELP_KEYS.map(([k, d]) => ({
    segs: [
      { text: k.padEnd(14), fg: t.accent },
      { text: d, fg: t.text },
    ],
  }));
  body.push(blankRow(), ...paragraph("Qualquer tecla fecha.", inner, t.dim));
  return boxRows("ajuda", body, chatOuterW, t, boxW);
}
