/**
 * The root component. It only wires things together:
 *   controller (app/controller.ts)  state + feature hooks
 *   screen     (app/screen.ts)      rows to print, geometry, hit map
 *   keyboard   (input/keyboard.ts)  key routing
 *   mouse      (input/mouse.ts)     clicks, wheel, selection, window focus
 * and prints the rows. See docs/ARCHITECTURE.md for the full map.
 */
import type { EventEmitter } from "node:events";
import { Box, useWindowSize } from "ink";
import { useEffect, useState } from "react";
import { onPreviewReady } from "../lib/imagePreview.js";
import { projectFiles } from "../lib/system.js";
import { term } from "../lib/terminal.js";
import type { AppState } from "../state/types.js";
import { useController } from "./app/controller.js";
import { useScreen } from "./app/screen.js";
import { useKeyboard } from "./input/keyboard.js";
import { useMouse } from "./input/mouse.js";
import { Rows } from "./RowLine.js";

export function App({ initial, mouse }: { initial: AppState; mouse?: EventEmitter }) {
  const { columns, rows: termRows } = useWindowSize();
  const ctl = useController(initial);
  const screen = useScreen(ctl, columns, termRows);
  useKeyboard(ctl, screen);
  useMouse(ctl, screen, mouse);

  const { core, view } = ctl;
  const { tab, theme: t } = core;

  // Animation clock: spinners while a tab is busy, the mascot on the welcome screen.
  const anyBusy = core.state.tabs.some((x) => x.busy);
  const welcome = tab.blocks.length === 0;
  const restarting = view.overlay?.kind === "restart";
  useEffect(() => {
    if (!anyBusy && !welcome && !restarting) return;
    const id = setInterval(() => view.setFrame((f) => f + 1), 120);
    return () => clearInterval(id);
  }, [anyBusy, welcome, restarting]);

  // `@` completion needs the file list of the active tab.
  useEffect(() => {
    if (screen.token?.kind === "@") projectFiles(tab.cwd).then(view.setFiles);
  }, [screen.token?.kind, tab.cwd]);

  // Image previews are made in the background; redraw when one is ready.
  const [, setPreviews] = useState(0);
  useEffect(() => onPreviewReady(() => setPreviews((n) => n + 1)), []);

  // Paint the terminal background (OSC 11) in the theme's colour.
  useEffect(() => {
    process.stdout.write(term.background(t.bg));
  }, [t.bg]);

  const { cols, height, middleH, sidebarW, chatOuterW, chatH, logsH } = screen;
  return (
    <Box flexDirection="column" width={cols} height={height}>
      <Rows rows={screen.headRows} width={cols} height={2} bg={t.bg} />
      <Box flexDirection="row" height={middleH}>
        {sidebarW > 0 && (
          <>
            <Box flexDirection="column" width={sidebarW}>
              <Rows rows={screen.sideRows} width={sidebarW} height={middleH} bg={t.panel} />
            </Box>
            <Box flexDirection="column" width={1}>
              <Rows rows={screen.divider} width={1} height={middleH} />
            </Box>
          </>
        )}
        <Box flexDirection="column" width={chatOuterW}>
          <Rows rows={screen.chatRows} width={chatOuterW} height={chatH + 1} bg={t.bg} />
          <Rows rows={screen.logsFinal} width={chatOuterW} height={logsH} bg={t.bg} />
          <Rows rows={screen.suggestFinal} width={chatOuterW} height={screen.suggestFinal.length} bg={t.bg} />
          <Rows rows={screen.attachRows} width={chatOuterW} height={screen.attachRows.length} bg={t.bg} />
          <Rows rows={screen.replyRows} width={chatOuterW} height={screen.replyRows.length} bg={t.bg} />
          <Rows rows={screen.inputFinal} width={chatOuterW} height={screen.inputH} bg={t.bg} />
        </Box>
      </Box>
      <Rows rows={screen.statusFinal} width={cols} height={1} />
    </Box>
  );
}
