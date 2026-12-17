/**
 * Orchestration ("orquestração"): flows defined in .md files that run after a
 * trigger (a ticket opened/finished/cancelled) or by hand.
 *
 * A triggered flow first shows an "ask" card in the chat; ▶ runs its steps in
 * order: `$ command` steps run here (stop on failure, the error goes to
 * Claude), text steps go to Claude as one turn and wait for it to end.
 */
import { type MutableRefObject, useMemo, useRef, useState } from "react";
import { type Flow, type FlowTrigger, TRIGGER_LABEL, flowRunsOn, loadFlows } from "../../lib/flows.js";
import { machineName } from "../../lib/sync.js";
import { notify } from "../../lib/notify.js";
import { runShell } from "../../lib/system.js";
import { listTickets } from "../../lib/tickets.js";
import type { FlowBlock } from "../../state/types.js";
import { I } from "../icons.js";
import type { AppCore } from "./useAppCore.js";
import type { SessionListeners, Sessions } from "./useSessions.js";
import type { ViewState } from "./useViewState.js";

type TicketRef = { id: number; title: string };

/** A new "ask" card for a flow, before the reducer gives it an id. */
function flowCard(f: Flow, reason: string, ticket?: TicketRef): Omit<FlowBlock, "id"> {
  return {
    kind: "flow",
    flowId: f.id,
    name: f.name,
    reason,
    ticket: ticket ? { id: ticket.id, title: ticket.title } : undefined,
    state: "ask",
    steps: f.steps.map((st) => ({ text: st.text, shell: st.shell, status: "pending" })),
  };
}

export function useFlows(core: AppCore, view: ViewState, sessions: Sessions, listeners: MutableRefObject<SessionListeners>) {
  const { dispatch, findTab, tab, notice } = core;
  const { send } = sessions;

  /** Bumped to re-read the flow files (edited here or outside). */
  const [flowsVersion, setFlowsVersion] = useState(0);
  const flows = useMemo(() => loadFlows(tab.cwd), [tab.cwd, flowsVersion]);
  const reloadFlows = () => setFlowsVersion((v) => v + 1);

  /** Flows waiting for the current turn to end before asking. */
  const pendingTriggers = useRef(new Map<string, Omit<FlowBlock, "id">[]>());
  /** A flow step Claude is working on: resolved when the turn ends. */
  const turnWaiters = useRef(new Map<string, (ok: boolean) => void>());
  /** Tabs with a flow running; triggers there are ignored so a flow cannot fire itself. */
  const flowRunning = useRef(new Set<string>());

  /** Queues an "ask" card for every flow on this trigger; shown when the tab is idle. */
  function raiseTrigger(tabId: string, trigger: FlowTrigger, ticket?: TicketRef) {
    if (flowRunning.current.has(tabId)) return;
    const target = findTab(tabId);
    if (!target) return;
    const matching = loadFlows(target.cwd).filter((f) => f.trigger === trigger && f.steps.length && flowRunsOn(f, machineName()));
    if (!matching.length) return;
    const list = pendingTriggers.current.get(tabId) ?? [];
    for (const f of matching) list.push(flowCard(f, ticket ? `ticket #${ticket.id} ${trigger.slice(7)}` : TRIGGER_LABEL[trigger], ticket));
    pendingTriggers.current.set(tabId, list);
    if (!target.busy) flushTriggers(tabId);
  }

  function flushTriggers(tabId: string) {
    const list = pendingTriggers.current.get(tabId);
    if (!list?.length) return;
    pendingTriggers.current.delete(tabId);
    for (const block of list) dispatch({ type: "add-flow", tabId, block });
    const target = findTab(tabId);
    if (target) notify(`Phoenix A · ${target.name}`, `Orquestração aguardando: ${list.map((b) => b.name).join(", ")}`);
  }

  // A ticket changed through Claude's tickets MCP: fire the flows on that trigger.
  listeners.current.ticketEvent = (tabId, text) => {
    const m = text.match(/^ticket #(\d+) (aberto|→ (finalizado|cancelado|pendente))/);
    if (!m) return;
    const id = Number(m[1]);
    const status = m[3] ?? "aberto";
    if (status === "pendente") return;
    const ticket = listTickets().find((x) => x.id === id);
    raiseTrigger(tabId, `ticket-${status}` as FlowTrigger, ticket ? { id, title: ticket.title } : { id, title: "" });
  };

  // A turn ended: resume the flow step waiting on it, or show cards queued meanwhile.
  listeners.current.turnEnd = (tabId, ok) => {
    const waiter = turnWaiters.current.get(tabId);
    if (waiter) {
      turnWaiters.current.delete(tabId);
      setTimeout(() => waiter(ok), 0);
      return;
    }
    setTimeout(() => flushTriggers(tabId), 0);
  };

  const flowBlock = (tabId: string, id: string) =>
    findTab(tabId)?.blocks.find((b): b is FlowBlock => b.kind === "flow" && b.id === id);

  /** Runs the steps from the first one not done: `$` steps here, the rest by Claude. */
  async function runFlow(tabId: string, id: string) {
    const target = findTab(tabId);
    const b = flowBlock(tabId, id);
    if (!target || !b) return;
    if (target.busy) return notice("espere a resposta terminar para rodar a orquestração");
    if (flowRunning.current.has(tabId)) return notice("já há uma orquestração rodando nesta aba");
    flowRunning.current.add(tabId);
    const steps = b.steps.map((st) => (st.status === "ok" ? st : { ...st, status: "pending" as const, output: undefined }));
    const patch = (p: Partial<FlowBlock>) => dispatch({ type: "patch-flow", tabId, id, patch: p });
    const setStep = (i: number, st: Partial<FlowBlock["steps"][number]>) => {
      steps[i] = { ...steps[i]!, ...st };
      patch({ steps: [...steps] });
    };
    patch({ state: "running", steps: [...steps] });
    const tag = `orquestração "${b.name}"${b.ticket ? ` · ticket #${b.ticket.id}${b.ticket.title ? ` ${b.ticket.title}` : ""}` : ""}`;
    try {
      let i = steps.findIndex((st) => st.status !== "ok");
      while (i >= 0 && i < steps.length) {
        const step = steps[i]!;
        if (step.shell) {
          setStep(i, { status: "running" });
          const { output, exitCode } = await runShell(step.text, target.cwd, 10 * 60_000);
          const tail = output.slice(-4000);
          if (exitCode !== 0) {
            setStep(i, { status: "fail", output: tail });
            patch({ state: "failed" });
            // The failure goes to Claude to fix; the user reruns the flow from this step.
            const fresh = findTab(tabId);
            if (fresh) {
              send(
                fresh,
                `[${tag}] o passo \`$ ${step.text}\` falhou (código ${exitCode}). Corrija a causa e não rode os passos seguintes; eu rodo a orquestração de novo depois.\n\`\`\`\n${tail.slice(-3000)}\n\`\`\``,
              );
            }
            return;
          }
          setStep(i, { status: "ok", output: tail });
          i++;
          continue;
        }
        // Consecutive instructions go to Claude together, as one turn.
        let j = i;
        while (j < steps.length && !steps[j]!.shell) j++;
        for (let k = i; k < j; k++) setStep(k, { status: "running" });
        const list = steps.slice(i, j).map((st, k) => `${i + k + 1}. ${st.text}`).join("\n");
        const fresh = findTab(tabId);
        if (!fresh) return;
        const done = new Promise<boolean>((resolve) => turnWaiters.current.set(tabId, resolve));
        send(fresh, `[${tag} · passo${j - i > 1 ? "s" : ""} ${i + 1}${j - i > 1 ? `–${j}` : ""} de ${steps.length}]\n${list}\nFaça só isso e responda em uma linha. Se não for possível, diga por quê.`);
        const ok = await done;
        for (let k = i; k < j; k++) setStep(k, { status: ok ? "ok" : "fail" });
        if (!ok) {
          patch({ state: "failed" });
          return;
        }
        i = j;
      }
      patch({ state: "done" });
      notice(`${I.check} orquestração "${b.name}" concluída`);
    } finally {
      flowRunning.current.delete(tabId);
    }
  }

  /** The "pular" button on an ask card. */
  const skipFlow = (tabId: string, id: string) => {
    const b = flowBlock(tabId, id);
    if (!b) return;
    dispatch({ type: "patch-flow", tabId, id, patch: { state: "skipped", steps: b.steps.map((st) => (st.status === "ok" ? st : { ...st, status: "skipped" })) } });
  };

  /** /orquestracao <id>, or ⏎ in the list: a manual run starts right away. */
  const runFlowNow = (f: Flow) => {
    if (tab.busy) return notice("espere a resposta terminar para rodar a orquestração");
    if (!flowRunsOn(f, machineName())) return notice(`"${f.name}" só roda em: ${f.machines.join(", ")} (este computador é "${machineName()}" · /sync nome muda)`, "error");
    if (!f.steps.length) return notice(`"${f.name}" não tem passos${f.trigger === "sempre" ? ": é uma regra que vale sempre, vai no prompt de todo agente" : ""}`);
    dispatch({ type: "add-flow", tabId: tab.id, block: { ...flowCard(f, "manual"), state: "running" } });
    // The block id is assigned by the reducer; run it once it is in the state.
    setTimeout(() => {
      const added = [...(findTab(tab.id)?.blocks ?? [])].reverse().find((b): b is FlowBlock => b.kind === "flow" && b.flowId === f.id);
      if (added) void runFlow(tab.id, added.id);
    }, 0);
  };

  /** Opens the flow list, re-reading the folder: files may have been added or edited outside. */
  const openFlows = () => {
    reloadFlows();
    view.setOverlay({ kind: "flows", index: 0 });
  };

  /** Sends `text` to the tab and resolves when that turn ends (true = no error). */
  function askAndWait(tabId: string, text: string): Promise<boolean> {
    const target = findTab(tabId);
    if (!target) return Promise.resolve(false);
    const done = new Promise<boolean>((resolve) => turnWaiters.current.set(tabId, resolve));
    send(target, text);
    return done;
  }

  return { flows, reloadFlows, raiseTrigger, runFlow, skipFlow, runFlowNow, openFlows, askAndWait };
}

export type Flows = ReturnType<typeof useFlows>;
