/** /req: sends an HTTP request and shows the answer; the model gets it with the next message. */
import { expandVars, formatReq, lastReq, parseReq, rememberReq, resolveUrl, sendReq } from "../../lib/req.js";
import type { Ctl } from "../app/controller.js";

export function runRequest(ctl: Ctl, arg: string): void {
  const { tab, dispatch, notice } = ctl.core;
  const raw = arg.trim() || lastReq(tab.cwd);
  if (!raw) return notice('use: /req [METHOD] <url> [-H "Name: value"] [body] · e.g. /req POST localhost:3000/orders {"item": 1}', "error");
  const spec = parseReq(raw);
  if (typeof spec === "string") return notice(spec, "error");
  // Shown as written ($TOKEN stays a name); sent with the variables filled in.
  const shown = resolveUrl(spec.url, tab.cwd);
  if (typeof shown === "string") return notice(shown, "error");
  const real = resolveUrl(expandVars(spec.url), tab.cwd);
  if (typeof real === "string") return notice(real, "error");
  rememberReq(tab.cwd, raw, shown);
  const tabId = tab.id;
  if (!arg.trim()) notice(`repeating: ${raw}`, "info", tabId);
  sendReq(spec, real)
    .then((r) => {
      const { markdown, context } = formatReq(spec, shown, r);
      dispatch({ type: "add-report", tabId, text: markdown, context });
    })
    .catch((err: Error) => {
      const why = err.name === "TimeoutError" ? "no answer in 30 s" : err.message;
      notice(`✗ ${spec.method} ${shown.href}: ${why}`, "error", tabId);
      dispatch({ type: "add-context", tabId, text: `[The user tried ${spec.method} ${shown.href} with /req and it failed: ${why}]` });
    });
}
