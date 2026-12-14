/**
 * When a session gets big enough to cost more and to confuse the model, the
 * next message starts a fresh session. The old transcript stays on screen.
 * The model receives only a short brief built here, from the messages we
 * already have — no extra turn is spent asking an overloaded model to summarize.
 *
 * Cached providers (Claude, DeepSeek, Grok) roll at 80k tokens or half the
 * window. The free model resends every token, so it rolls at 40k.
 */
import { peelAside, withoutAsides } from "./aside.js";
import { peelReply } from "./reply.js";
import type { Block, Tab, ToolBlock } from "../state/types.js";

/** Hard cap of the brief. About 400 tokens, not a second copy of the chat. */
export const BRIEF_CHARS = 1_500;

const CACHED_CAP = 80_000;
const FREE_CAP = 40_000;

/** Tokens at which the next message should open a new session. */
export function rollLimit(window: number, cached = true): number {
  const w = window > 0 ? window : 200_000;
  return Math.min(cached ? CACHED_CAP : FREE_CAP, Math.floor(w * 0.5));
}

/** Blocks that belong to the live session. Older ones were already folded into a brief. */
export function eraBlocks(tab: Pick<Tab, "blocks" | "foldedAt">): Block[] {
  if (!tab.foldedAt) return tab.blocks;
  const at = tab.blocks.findIndex((b) => b.id === tab.foldedAt);
  return at < 0 ? tab.blocks : tab.blocks.slice(at + 1);
}

/** Rough token count of a transcript. Tool bodies count, because that is where the bulk is. */
export function estimateTokens(blocks: Block[]): number {
  let chars = 0;
  for (const b of blocks) {
    if (b.kind === "user" || b.kind === "text") chars += b.text.length;
    else if (b.kind === "tool") {
      chars += Math.min(b.result?.length ?? 0, 100_000);
      chars += Math.min(JSON.stringify(b.input).length, 100_000);
    } else if (b.kind === "shell") chars += Math.min(b.output.length, 20_000);
  }
  return Math.ceil(chars / 4);
}

function liveTokens(tab: Tab, era: Block[]): number {
  return tab.contextUsed > 0 ? tab.contextUsed : estimateTokens(era);
}

/** True when this tab's live session is large enough that continuing it costs more than it helps. */
export function shouldRoll(tab: Tab, cached = true): boolean {
  if (!tab.sessionId || tab.permission) return false;
  const era = eraBlocks(tab);
  const users = era.filter((b) => b.kind === "user").length;
  if (users < 2) return false;
  return liveTokens(tab, era) >= rollLimit(tab.contextWindow, cached);
}

function oneLine(text: string, max: number): string {
  const plain = text.replace(/[#*`>|]/g, "").replace(/\s+/g, " ").trim();
  if (!plain) return "";
  if (plain.length <= max) return plain;
  return plain.slice(0, max - 1).trimEnd() + "…";
}

function fileOf(block: ToolBlock, cwd: string): string | undefined {
  const raw = block.input.file_path ?? block.input.path ?? block.input.notebook_path;
  if (typeof raw !== "string" || !raw) return undefined;
  const rel = cwd && raw.startsWith(cwd) ? raw.slice(cwd.length).replace(/^\//, "") : raw;
  return rel.length > 90 ? rel.slice(-90) : rel;
}

/**
 * Objective brief of one era: why it started, the latest ask, the last answer,
 * files touched, open tasks. Tool output is left out. Capped at BRIEF_CHARS.
 */
export function sessionBrief(blocks: Block[], tab: Pick<Tab, "cwd" | "tasks" | "foldedBrief">): string | undefined {
  // An aside is about to be deleted, or already should be: it is not part of the work.
  blocks = withoutAsides(blocks);
  const users = blocks
    .filter((b) => b.kind === "user")
    .map((b) => oneLine(peelReply(peelAside(b.text).text).text, 140))
    .filter(Boolean);
  if (!users.length && !tab.foldedBrief) return undefined;

  const lines: string[] = ["[Sessão anterior encerrada por tamanho. Continue só com isto; não reconstrua o histórico.]"];
  if (tab.foldedBrief) {
    const previous = oneLine(tab.foldedBrief.replace(/^\[[^\]]*\]\s*/, ""), 220);
    if (previous) lines.push(`Já combinado: ${previous}`);
  }
  if (users.length) {
    lines.push(`Objetivo: ${users[0]}`);
    const last = users[users.length - 1]!;
    if (last !== users[0]) lines.push(`Último pedido: ${last}`);
  }
  const answer = [...blocks].reverse().find((b) => b.kind === "text" && b.text.trim());
  if (answer?.kind === "text") {
    const state = oneLine(answer.text, 360);
    if (state) lines.push(`Estado: ${state}`);
  }
  const files: string[] = [];
  for (let i = blocks.length - 1; i >= 0 && files.length < 8; i--) {
    const b = blocks[i]!;
    if (b.kind !== "tool") continue;
    const f = fileOf(b, tab.cwd);
    if (f && !files.includes(f)) files.push(f);
  }
  if (files.length) lines.push(`Arquivos: ${files.reverse().join(", ")}`);
  const open = tab.tasks
    .filter((t) => t.status !== "completed")
    .slice(0, 5)
    .map((t) => oneLine(t.content, 90))
    .filter(Boolean);
  if (open.length) lines.push(`Pendências: ${open.join("; ")}`);

  let brief = lines.join("\n");
  if (brief.length > BRIEF_CHARS) brief = brief.slice(0, BRIEF_CHARS - 1).trimEnd() + "…";
  return brief;
}

function formatTokens(n: number): string {
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** The brief and the one notice shown in the chat, or nothing when the session should keep going. */
export function planRoll(tab: Tab, cached = true): { brief: string; notice: string } | undefined {
  if (!shouldRoll(tab, cached)) return undefined;
  const era = eraBlocks(tab);
  const brief = sessionBrief(era, tab);
  if (!brief) return undefined;
  const size = liveTokens(tab, era);
  const notice = `sessão nova · a anterior estava em ~${formatTokens(size)} tokens (limite ${formatTokens(rollLimit(tab.contextWindow, cached))}). O histórico acima fica na tela; daqui pra frente o agente recebe só este resumo:\n\n${brief}`;
  return { brief, notice };
}
