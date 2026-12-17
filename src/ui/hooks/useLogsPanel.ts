/**
 * The logs panel under the chat: follows a docker container or a shell
 * command, marks errors, and sends an error with its stack trace to Claude.
 */
import { useEffect, useRef, useState } from "react";
import { LogStream, dockerContainers } from "../../lib/logs.js";
import { findRefs, shortPath } from "../../lib/sourceRefs.js";
import { detectTestCommand, discoveryPrompt, falhas, parseTestCmd, scoreboard, saveTestCommand, savedTestCommand, unsafeDeno } from "../../lib/testRunner.js";
import type { Tab } from "../../state/types.js";
import type { Flows } from "./useFlows.js";
import type { LogsView } from "../../view/logsRows.js";
import type { AppCore } from "./useAppCore.js";
import type { Sessions } from "./useSessions.js";
import type { ViewState } from "./useViewState.js";

export function useLogsPanel(core: AppCore, view: ViewState, sessions: Sessions, flows: Flows) {
  const { dispatch, tab, notice, findTab } = core;
  const streamRef = useRef<LogStream | undefined>(undefined);
  /** Bumped on every new log line, to re-render. */
  const [, setTick] = useState(0);
  const [logsView, setLogsView] = useState<LogsView>({ errorsOnly: false, scroll: 0, focused: false });
  /** Running docker containers, offered in the palette. */
  const [containers, setContainers] = useState<string[]>([]);

  useEffect(() => {
    dockerContainers().then(setContainers);
    return () => streamRef.current?.stop();
  }, []);

  /** `/logs <container>` follows a docker container; anything else runs as a shell command. */
  async function openLogs(spec: string) {
    const list = await dockerContainers();
    setContainers(list);
    let target = spec.trim();
    if (!target) {
      if (streamRef.current) return view.setFocus("logs");
      if (list.length === 1) target = list[0]!;
      else
        return notice(
          list.length
            ? `qual container? ${list.join(", ")} · use /logs <nome> (ou /logs <comando>, ex.: /logs tail -f app.log)`
            : "nenhum container rodando · use /logs <comando>, ex.: /logs tail -f app.log",
        );
    }
    startStream(target, list.includes(target));
  }

  function startStream(spec: string, isContainer: boolean, testes = false, cwd = tab.cwd) {
    streamRef.current?.stop();
    const stream = new LogStream(spec, isContainer, cwd, () => setTick((n) => n + 1));
    stream.testes = testes;
    streamRef.current = stream;
    stream.start();
    setLogsView({ errorsOnly: false, scroll: 0, focused: true, selected: undefined });
    view.setFocus("logs");
  }

  /**
   * `/teste <comando>` runs and saves that command for this folder; `/teste` uses the saved one,
   * then the project's `test` task, and without either asks the agent to find a safe one;
   * `/teste novo` forgets the saved command and asks the agent again.
   */
  function openTests(spec: string) {
    const arg = spec.trim();
    const target = tab;
    if (arg === "novo") {
      saveTestCommand(target.cwd, undefined);
      return void discoverTests(target);
    }
    if (arg) saveTestCommand(target.cwd, arg);
    const cmd = arg || savedTestCommand(target.cwd) || detectTestCommand(target.cwd);
    if (cmd) return startStream(cmd, false, true, target.cwd);
    void discoverTests(target);
  }

  /** The agent of the tab reads the repository and answers with a safe command (TESTE_CMD: …). */
  async function discoverTests(target: Tab) {
    if (target.mode === "chat") return notice("para achar os testes o agente precisa de ferramentas: troque para AGENTE (⇧tab) e rode /teste de novo", "error");
    if (target.busy) return notice("espere a resposta atual terminar e rode /teste de novo", "error");
    notice(`${target.name}: sem task \`test\`, o agente vai procurar os testes seguros do projeto…`);
    view.setFocus("input");
    const ok = await flows.askAndWait(target.id, discoveryPrompt(target.cwd));
    const last = [...(findTab(target.id)?.blocks ?? [])].reverse().find((b) => b.kind === "text");
    const cmd = ok && last?.kind === "text" ? parseTestCmd(last.text) : undefined;
    if (!cmd) return notice("o agente não achou um comando de teste seguro · use /teste <comando>", "error", target.id);
    if (unsafeDeno(cmd)) return notice(`não rodei: o comando libera rede/escrita (${cmd}) · /teste novo pede de novo`, "error", target.id);
    saveTestCommand(target.cwd, cmd);
    notice(`comando de teste salvo para ${target.name} (/teste novo procura de novo)`, "info", target.id);
    startStream(cmd, false, true, target.cwd);
  }

  /** Sends every failure of the last test run to Claude. */
  function fixTests() {
    const stream = streamRef.current;
    if (!stream) return;
    const lines = stream.lines.map((l) => l.text);
    const score = scoreboard(lines);
    if (score && !score.fail) return notice("nenhum teste falhando na última execução");
    const excerpt = falhas(lines);
    const files = [...new Set(findRefs(excerpt, tab.cwd).map((r) => `${shortPath(r.path, tab.cwd)}:${r.line}`))];
    const text = [
      `Os testes de \`${stream.spec}\` estão falhando${score ? ` (${score.fail} de ${score.pass + score.fail})` : ""}. Ache a causa raiz de cada falha e proponha a correção; não mude o teste para ele passar, a menos que o teste esteja errado (diga por quê).`,
      "```",
      excerpt,
      "```",
      ...(files.length ? [`Arquivos citados: ${files.join(", ")}`] : []),
    ].join("\n");
    view.setFocus("input");
    if (tab.busy) {
      dispatch({ type: "queue", tabId: tab.id, item: { text } });
      return notice("correção dos testes entrou na fila");
    }
    sessions.send(tab, text);
  }

  function closeLogs() {
    streamRef.current?.stop();
    streamRef.current = undefined;
    if (view.focus === "logs") view.setFocus("input");
    setTick((n) => n + 1);
  }

  const stopLogs = () => streamRef.current?.stop();

  /** Sends the selected (or the last) error with its stack trace to Claude. */
  function investigate() {
    const stream = streamRef.current;
    if (!stream) return;
    const index = logsView.selected ?? stream.lastError();
    if (index === undefined) return notice("nenhum erro no log ainda: clique numa linha para escolher o que investigar");
    const excerpt = stream.excerpt(index);
    const files = [...new Set(findRefs(excerpt, tab.cwd).map((r) => `${shortPath(r.path, tab.cwd)}:${r.line}`))];
    const text = [
      `Investigue este erro do log de \`${stream.spec}\`: ache a causa raiz no código (não só o sintoma) e proponha a correção.`,
      "```",
      excerpt,
      "```",
      ...(files.length ? [`Arquivos citados no stack: ${files.join(", ")}`] : []),
    ].join("\n");
    view.setFocus("input");
    if (tab.busy) {
      dispatch({ type: "queue", tabId: tab.id, item: { text } });
      return notice("investigação entrou na fila");
    }
    sessions.send(tab, text);
  }

  const toggleErrorsOnly = () => setLogsView((v) => ({ ...v, errorsOnly: !v.errorsOnly, scroll: 0 }));

  // `stream` is for rendering; handlers read `streamRef` so they see a stream opened or closed since.
  return { stream: streamRef.current, streamRef, logsView, setLogsView, containers, openLogs, openTests, fixTests, closeLogs, stopLogs, investigate, toggleErrorsOnly };
}

export type LogsPanel = ReturnType<typeof useLogsPanel>;
