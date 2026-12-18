/**
 * The logs panel under the chat: follows a docker container or a shell
 * command, marks errors, and sends an error with its stack trace to Claude.
 */
import { useEffect, useRef, useState } from "react";
import { LogStream, dockerContainers } from "../../lib/logs.js";
import { findRefs, shortPath } from "../../lib/sourceRefs.js";
import { detectTestCommand, discoveryPrompt, failures, parseTestCmd, scoreboard, saveTestCommand, savedTestCommand, unsafeDeno } from "../../lib/testRunner.js";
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
            ? `which container? ${list.join(", ")} · use /logs <name> (or /logs <command>, e.g. /logs tail -f app.log)`
            : "no container running · use /logs <command>, e.g. /logs tail -f app.log",
        );
    }
    startStream(target, list.includes(target));
  }

  function startStream(spec: string, isContainer: boolean, tests = false, cwd = tab.cwd) {
    streamRef.current?.stop();
    const stream = new LogStream(spec, isContainer, cwd, () => setTick((n) => n + 1));
    stream.tests = tests;
    streamRef.current = stream;
    stream.start();
    setLogsView({ errorsOnly: false, scroll: 0, focused: true, selected: undefined });
    view.setFocus("logs");
  }

  /**
   * `/test <command>` runs and saves that command for this folder; `/test` uses the saved one,
   * then the project's `test` task, and without either asks the agent to find a safe one;
   * `/test new` forgets the saved command and asks the agent again.
   */
  function openTests(spec: string) {
    const arg = spec.trim();
    const target = tab;
    if (arg === "new") {
      saveTestCommand(target.cwd, undefined);
      return void discoverTests(target);
    }
    if (arg) saveTestCommand(target.cwd, arg);
    const cmd = arg || savedTestCommand(target.cwd) || detectTestCommand(target.cwd);
    if (cmd) return startStream(cmd, false, true, target.cwd);
    void discoverTests(target);
  }

  /** The agent of the tab reads the repository and answers with a safe command (TEST_CMD: …). */
  async function discoverTests(target: Tab) {
    if (target.mode === "chat") return notice("to find the tests the agent needs tools: switch to AGENT (⇧tab) and run /test again", "error");
    if (target.busy) return notice("wait for the current answer to finish and run /test again", "error");
    notice(`${target.name}: no \`test\` task, the agent will look for the project's safe tests…`);
    view.setFocus("input");
    const ok = await flows.askAndWait(target.id, discoveryPrompt(target.cwd));
    const last = [...(findTab(target.id)?.blocks ?? [])].reverse().find((b) => b.kind === "text");
    const cmd = ok && last?.kind === "text" ? parseTestCmd(last.text) : undefined;
    if (!cmd) return notice("the agent found no safe test command · use /test <command>", "error", target.id);
    if (unsafeDeno(cmd)) return notice(`not run: the command allows network/write (${cmd}) · /test new asks again`, "error", target.id);
    saveTestCommand(target.cwd, cmd);
    notice(`test command saved for ${target.name} (/test new searches again)`, "info", target.id);
    startStream(cmd, false, true, target.cwd);
  }

  /** Sends every failure of the last test run to Claude. */
  function fixTests() {
    const stream = streamRef.current;
    if (!stream) return;
    const lines = stream.lines.map((l) => l.text);
    const score = scoreboard(lines);
    if (score && !score.fail) return notice("no failing tests in the last run");
    const excerpt = failures(lines);
    const files = [...new Set(findRefs(excerpt, tab.cwd).map((r) => `${shortPath(r.path, tab.cwd)}:${r.line}`))];
    const text = [
      `The tests of \`${stream.spec}\` are failing${score ? ` (${score.fail} of ${score.pass + score.fail})` : ""}. Find the root cause of each failure and propose the fix; do not change a test to make it pass unless the test is wrong (say why).`,
      "```",
      excerpt,
      "```",
      ...(files.length ? [`Files mentioned: ${files.join(", ")}`] : []),
    ].join("\n");
    view.setFocus("input");
    if (tab.busy) {
      dispatch({ type: "queue", tabId: tab.id, item: { text } });
      return notice("test fix queued");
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
    if (index === undefined) return notice("no error in the log yet: click a line to choose what to investigate");
    const excerpt = stream.excerpt(index);
    const files = [...new Set(findRefs(excerpt, tab.cwd).map((r) => `${shortPath(r.path, tab.cwd)}:${r.line}`))];
    const text = [
      `Investigate this error from the \`${stream.spec}\` log: find the root cause in the code (not just the symptom) and propose the fix.`,
      "```",
      excerpt,
      "```",
      ...(files.length ? [`Files in the stack trace: ${files.join(", ")}`] : []),
    ].join("\n");
    view.setFocus("input");
    if (tab.busy) {
      dispatch({ type: "queue", tabId: tab.id, item: { text } });
      return notice("investigation queued");
    }
    sessions.send(tab, text);
  }

  const toggleErrorsOnly = () => setLogsView((v) => ({ ...v, errorsOnly: !v.errorsOnly, scroll: 0 }));

  // `stream` is for rendering; handlers read `streamRef` so they see a stream opened or closed since.
  return { stream: streamRef.current, streamRef, logsView, setLogsView, containers, openLogs, openTests, fixTests, closeLogs, stopLogs, investigate, toggleErrorsOnly };
}

export type LogsPanel = ReturnType<typeof useLogsPanel>;
