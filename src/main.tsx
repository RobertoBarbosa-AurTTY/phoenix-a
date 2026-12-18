#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { EventEmitter } from "node:events";
import { render } from "ink";
import { mouseFilteredStdin, term } from "./lib/terminal.js";
import { expandHome, loadConfig } from "./lib/system.js";
import { seedAgents } from "./lib/agents.js";
import { defaultLocalEnv, migrateLocal } from "./lib/migrate.js";
import { ticketsDir } from "./lib/tickets.js";
import { freeQuota } from "./lib/freeQuota.js";
import { seedFlows } from "./lib/flows.js";
import { restartPhx, restartRequested } from "./lib/restart.js";
import { ORCHESTRATOR } from "./providers/models.js";
import { newTab } from "./state/reducer.js";
import type { AppState } from "./state/types.js";
import { App } from "./ui/App.js";

const arg = process.argv[2];
if (arg === "-h" || arg === "--help") {
  console.log("usage: phx [directory]\n\nPhoenix A: terminal chat for Claude Code and DeepSeek. F1 inside the app shows the shortcuts.");
  process.exit(0);
}

try {
  execFileSync("claude", ["--version"], { stdio: "ignore" });
} catch {
  console.error("phx: the `claude` command (Claude Code) was not found in PATH.");
  process.exit(1);
}

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("phx: must run in an interactive terminal.");
  process.exit(1);
}

const cwd = resolve(expandHome(arg ?? process.cwd()));
if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
  console.error(`phx: not a directory: ${cwd}`);
  process.exit(1);
}

migrateLocal(defaultLocalEnv(ticketsDir()));
const config = await loadConfig();
seedAgents();
seedFlows();
const saved = (config.tabs ?? []).filter((d) => d !== cwd && existsSync(d)).slice(0, 8);
// phx always runs on DeepClaude: a model saved in the config (sonnet, deepseek…) is not restored.
const defaultModel = ORCHESTRATOR;
const tabs = [cwd, ...saved].map((dir) => newTab(dir, defaultModel));

const initial: AppState = {
  tabs,
  active: 0,
  theme: config.theme ?? "onyx",
  sidebar: config.sidebar ?? true,
  // The minimized strip has no way in any more (ctrl+b only shows/hides), so never start in it.
  sidebarMini: false,
  redact: config.redact ?? true,
  // Economical defaults: Sonnet, low effort, folded processing details.
  defaultModel,
  effort: config.effort ?? "low",
  details: config.details ?? false,
  commands: config.commands ?? [],
  limits: config.limits,
  agent: config.agent,
  tickets: config.tickets ?? true,
  prune: config.prune ?? true,
  freeUsed: freeQuota().used,
};

const mouse = new EventEmitter();
const stdin = mouseFilteredStdin(
  (e) => mouse.emit("mouse", e),
  (focused) => mouse.emit("focus", focused),
);
const restoreTerminal = () => process.stdout.write(term.mouseOff + term.resetBackground);
process.on("exit", restoreTerminal);

const app = render(<App initial={initial} mouse={mouse} />, {
  stdin,
  alternateScreen: true,
  // Incremental rendering garbles the first row when combined with the kitty protocol.
  incrementalRendering: Boolean(process.env.CTUI_INCR),
  exitOnCtrlC: false,
  kittyKeyboard: { mode: process.env.CTUI_NO_KITTY ? "disabled" : "auto" },
  maxFps: 30,
});

// Mouse reports start after Ink has switched to the alternate screen.
process.stdout.write(term.mouseOn);

await app.waitUntilExit();
if (restartRequested()) {
  restoreTerminal();
  restartPhx();
}
process.exit(0);
