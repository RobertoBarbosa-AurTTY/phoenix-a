/**
 * Completion under the input: `/` lists commands (Phoenix A's own first, then
 * Claude Code's and its skills), `@` lists project files. Pure ranking only;
 * accepting a suggestion is in `inputKeys` and the `suggest:` click action.
 */
import type { ListItem } from "../chrome.js";
import { CLAUDE_COMMANDS, LOCAL_COMMANDS } from "../app/commands.js";
import type * as ed from "../editor.js";

export function slashSuggestions(query: string, commands: string[]): ListItem[] {
  const q = query.toLowerCase();
  const names = new Set([...Object.keys(CLAUDE_COMMANDS), ...commands]);
  const remote = [...names]
    .filter((c) => !LOCAL_COMMANDS.some((l) => l.name === c))
    .map((c) => ({ name: c, description: CLAUDE_COMMANDS[c] ?? "skill / comando do Claude Code" }));
  return [...LOCAL_COMMANDS, ...remote]
    .filter((c) => c.name.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.name.startsWith(q)) - Number(!b.name.startsWith(q)))
    .slice(0, 8)
    .map((c) => ({ label: `/${c.name}`, detail: c.description }));
}

/** Files containing the query; names starting with it first, then shorter paths. */
export function fileSuggestions(query: string, files: string[]): ListItem[] {
  const q = query.toLowerCase();
  const ranked = files
    .filter((f) => f.toLowerCase().includes(q))
    .sort((a, b) => {
      const an = a.slice(a.lastIndexOf("/") + 1).toLowerCase().startsWith(q);
      const bn = b.slice(b.lastIndexOf("/") + 1).toLowerCase().startsWith(q);
      return Number(bn) - Number(an) || a.length - b.length;
    });
  return ranked.slice(0, 6).map((f) => ({ label: `@${f}` }));
}

/** The completion token under the cursor (`/cmd` or `@file`). */
export type Token = NonNullable<ReturnType<typeof ed.activeToken>>;

export function suggestionsFor(token: Token, commands: string[], files: string[]): ListItem[] {
  return token.kind === "/" ? slashSuggestions(token.query, commands) : fileSuggestions(token.query, files);
}
