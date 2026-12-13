/**
 * The logs panel under the chat: follows a docker container or a shell
 * command, marks errors, and sends an error with its stack trace to Claude.
 */
import { useEffect, useRef, useState } from "react";
import { LogStream, dockerContainers } from "../../lib/logs.js";
import { findRefs, shortPath } from "../../lib/sourceRefs.js";
import type { LogsView } from "../../view/logsRows.js";
import type { AppCore } from "./useAppCore.js";
import type { Sessions } from "./useSessions.js";
import type { ViewState } from "./useViewState.js";

export function useLogsPanel(core: AppCore, view: ViewState, sessions: Sessions) {
  const { dispatch, tab, notice } = core;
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
    streamRef.current?.stop();
    const stream = new LogStream(target, list.includes(target), tab.cwd, () => setTick((n) => n + 1));
    streamRef.current = stream;
    stream.start();
    setLogsView({ errorsOnly: false, scroll: 0, focused: true, selected: undefined });
    view.setFocus("logs");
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
  return { stream: streamRef.current, streamRef, logsView, setLogsView, containers, openLogs, closeLogs, stopLogs, investigate, toggleErrorsOnly };
}

export type LogsPanel = ReturnType<typeof useLogsPanel>;
