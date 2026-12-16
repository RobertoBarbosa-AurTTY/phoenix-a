/**
 * /gastos [dias]: usage and cost of the last days, from every computer when
 * the sync database answers, else from this computer's own history.
 */
import { defaultEngine, syncConfigured } from "../../lib/sync.js";
import { rastroMarkdown, readLastCalls } from "../../lib/trace.js";
import { readUsage, reportMarkdown, summarize } from "../../lib/usage.js";
import type { Ctl } from "../app/controller.js";

export function showUsage(ctl: Ctl, arg: string): void {
  const { tab, dispatch, notice } = ctl.core;
  const days = arg ? Number(arg) : 7;
  if (!Number.isInteger(days) || days < 1 || days > 90) return notice("use: /gastos (7 dias) ou /gastos <1–90>", "error");
  const tabId = tab.id;
  const since = new Date();
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - (days - 1));
  const show = (rows: Parameters<typeof summarize>[0], source: string) =>
    dispatch({ type: "add-report", tabId, text: reportMarkdown(summarize(rows, days), source) });
  if (!syncConfigured()) return show(readUsage(), "só este computador (sync desligado)");
  notice("⟳ buscando o histórico de todos os computadores…", "info", tabId);
  defaultEngine()
    .usage(since)
    .then((rows) => show(rows, "todos os computadores"))
    .catch((err: Error) => show(readUsage(), `só este computador (banco indisponível: ${err.message})`));
}

/** /rastro [n]: the last n calls with model, tokens, cost, time and outcome (this computer). */
export function showTrace(ctl: Ctl, arg: string): void {
  const { tab, dispatch, notice } = ctl.core;
  const limit = arg ? Number(arg) : 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return notice("use: /rastro (20 chamadas) ou /rastro <1–100>", "error");
  dispatch({ type: "add-report", tabId: tab.id, text: rastroMarkdown(readLastCalls(limit), limit) });
}
