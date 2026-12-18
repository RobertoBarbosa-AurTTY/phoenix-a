/**
 * Static tables: the app's own slash commands, the Claude Code commands it
 * describes in completion, effort levels and spinner frames.
 *
 * To add a slash command: list it in LOCAL_COMMANDS (for completion and the
 * description) and handle it in `input/slashCommands.ts`.
 */

export interface Command {
  name: string;
  description: string;
}

/** Commands Phoenix A handles itself; they never reach the backend. */
export const LOCAL_COMMANDS: Command[] = [
  { name: "new", description: "starts a new conversation" },
  { name: "req", description: "tests an endpoint: /req POST localhost:3000/orders {\"item\": 1} · -H \"Authorization: Bearer $TOKEN\" · /req repeats" },
  { name: "spending", description: "usage and cost per day, model and computer (e.g. /spending 30)" },
  { name: "trace", description: "latest calls: request, model, tokens, cost, time and result (e.g. /trace 50)" },
  { name: "sync", description: "syncs now with your other computers · /sync name work names this PC" },
  { name: "work", description: "marks this project as work: its code does not go to DeepSeek (delegate_code off) · /work on|off" },
  { name: "filter", description: "turns the mask for secrets and personal data (LGPD) on/off" },
  { name: "logs", description: "logs panel: /logs <container> or /logs <command>" },
  { name: "test", description: "tests in watch mode with a score and a fix button; without a `test` task, the agent finds the safe tests · /test <command> · /test new" },
  { name: "chat", description: "CHAT mode: conversation only, no tools" },
  { name: "agent", description: "AGENT mode: reads, edits and runs commands" },
  { name: "agents", description: "picks the agent (focus, analytical, tutor…) or edits its .md · ^g" },
  { name: "tickets", description: "demand tickets in Obsidian: open, finish, cancel · /tickets on|off" },
  { name: "economy", description: "prunes old tool outputs on the free model (no cache): /economy on|off" },
  { name: "flows", description: "rules and flows for every agent (e.g. when done → tests → commit → push)" },
  { name: "model", description: "switches this tab's model; each tab has its own (e.g. /model sonnet, /model free)" },
  { name: "deepclaude pro", description: "DeepClaude Pro in this tab (V4 Pro · pay-per-use API)" },
  { name: "deepclaude flash", description: "DeepClaude Flash in this tab (pay-per-use API)" },
  { name: "deepseek", description: "enter the DeepSeek API key in a popup (then: /deepclaude pro or /deepclaude flash)" },
  { name: "sandbase", description: "enter the SandBase key in a popup (then: /model free)" },
  { name: "secret", description: "enter a password/token in a popup, without going through the chat (e.g. /secret DB_PASSWORD)" },
  { name: "effort", description: "reasoning level: low (cheap), medium, high" },
  { name: "details", description: "shows/folds the processing steps" },
  { name: "theme", description: "switches the colour theme" },
  { name: "tab", description: "opens a tab in another folder" },
  { name: "close", description: "closes the current tab" },
  { name: "sidebar", description: "shows/hides the side panel" },
  { name: "balance", description: "DeepSeek: balance, conversation cost and peak hours" },
  { name: "help", description: "keyboard shortcuts" },
  { name: "quit", description: "closes Phoenix A" },
];

/** Claude Code commands that work in this mode, with descriptions; others come from the CLI. */
export const CLAUDE_COMMANDS: Record<string, string> = {
  usage: "plan usage and limits, in a popup",
  context: "how much of the context is in use",
  compact: "summarizes the conversation to free context",
  cost: "session cost and tokens",
  init: "creates a CLAUDE.md for the project",
  review: "reviews a pull request",
  "security-review": "security review of the changes",
  "release-notes": "what's new in Claude Code",
};

/** `/effort` levels, in the order the command cycles through them. */
export const EFFORTS = ["low", "medium", "high"];

/** The effort level after `current`, wrapping around. */
export const nextEffort = (current: string): string => EFFORTS[(EFFORTS.indexOf(current) + 1) % EFFORTS.length]!;

/** Claude's spinner. */
export const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
