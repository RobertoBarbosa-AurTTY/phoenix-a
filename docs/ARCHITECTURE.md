# Architecture

How Phoenix A is put together, and where to change things.

## The big picture

```
main.tsx ── reads config, builds the initial AppState, renders <App>
   │
   ▼
ui/App.tsx ── composition root (≈80 lines): wires the four pieces below and prints rows
   │
   ├── ui/app/controller.ts   useController(): all state + feature hooks, returned as `Ctl`
   ├── ui/app/screen.ts       useScreen(ctl): every row to print, geometry, mouse hit map
   ├── ui/input/keyboard.ts   useKeyboard(ctl, screen): routes keys
   └── ui/input/mouse.ts      useMouse(ctl, screen, emitter): clicks, wheel, selection, focus
```

Data moves in one direction:

```
backend process ──events──▶ useSessions ──dispatch──▶ reducer (state/) ──▶ useScreen ──rows──▶ Ink
       ▲                                                                       │
       └────── send / respond ◀── feature hooks ◀── input routers ◀── keys, clicks (hit map)
```

There are three layers, and each one only imports from the layers under it. Two exceptions:
the type-only declarations in `ui/app/types.ts` are shared by all UI code, and `lib/logs.ts` and
`lib/sourceRefs.ts` use the text primitives in `text/segments.ts`.

| Layer | Folders | Rule |
|---|---|---|
| **Domain** | `claude/`, `providers/`, `lib/`, `state/` | No React and no UI. Processes, files, parsing, the reducer. |
| **Rendering** | `text/`, `view/`, `ui/chrome.ts`, `ui/sidebarRows.ts`, `ui/overlays/` | Pure functions from data to `Row[]`. No state and no side effects. |
| **Interaction** | `ui/hooks/`, `ui/input/`, `ui/app/` | React hooks own state and actions. Routers map keys and clicks to actions. |

## Rendering model

Ink is used only as a row printer. Everything on screen is first laid out in plain TypeScript as
`Row[]` (`text/segments.ts`): a row is a list of styled segments (`Seg`). Then `<Rows>`
(`ui/RowLine.tsx`) prints them. This keeps layout testable and avoids Ink's flexbox for
anything complex.

A segment or a whole row can carry an **action id** such as `"tool:<id>"` or `"perm:y"`. After
each render, `useScreen` records where every action landed (`app/hits.ts`). A click looks up the
action under the pointer and runs it through `input/actions.ts`. The same ids also work from the
keyboard: ⏎ on a selected chat row runs its action.

**Images.** Terminals like Alacritty cannot draw real images, so pictures are drawn with "▀"
half-blocks: each cell is two pixels, one as the foreground and one as the background. Pasted
screenshots get their preview in `lib/image.ts`. Images the agent shows with `![alt](path)` are
handled in `lib/imagePreview.ts`:
- the path is looked up in the tab's cwd;
- the preview is built in the background and cached, and the chat redraws when it is ready;
- `img:<path>` opens the file in a desktop viewer (viewnior or feh first, xdg-open last).

Screen rows, from top to bottom (`app/screen.ts`):

```
0–1    header (tabs)                                   chrome.ts headerRows
2…     sidebar │ chat pane                             sidebarRows.ts │ view/chatRows.ts or overlays/
             │   logs panel (when open)                view/logsRows.ts
             │   completion list, attachments, input   chrome.ts inputRows / listRows
last   status bar                                      chrome.ts statusRow
```

When an overlay is open, it replaces the chat rows. `overlays/index.ts` picks the renderer.

## State

| Where | What | Persisted |
|---|---|---|
| `state/types.ts` + `state/reducer.ts` | tabs, blocks of each conversation, settings, plan limits | settings and tab dirs → `~/.config/phoenix-a/config.json` (in `useWorkspace`) |
| `ui/hooks/useViewState.ts` | focus, open overlay, input editor and history, scroll, selection, sidebar cursor, attachments | no |
| feature hooks | their own refs and caches (sessions map, log stream, flow runner state, file lists) | no |

The reducer is the only place conversation data changes. Hooks call `dispatch`.

`core.stateRef` always holds the latest state. Use it in callbacks that outlive a render, such
as session events, timers and async file work. For the same reason, `useSessions` subscribes
each backend once and reaches the current render's functions through a `latest` ref. That way
an event never runs a stale closure.

## Feature hooks (`ui/hooks/`)

Each hook owns one feature: its state, its actions, and its effects. `app/controller.ts` creates
them in dependency order. A hook only receives hooks created before it:

```
useAppCore ─ useViewState ─ useSessions ─ useFlows ─ useTickets ─ useAgents
                                                   └ useFileEditor, useLogsPanel, useCodeEdit, useWorkspace
```

| Hook | Owns |
|---|---|
| `useAppCore` | reducer state, active tab, theme, `findTab`, `notice` (one-line system message) |
| `useViewState` | UI-only state (see above), the animation frame, window focus |
| `useSessions` | one Claude Code session per tab, `send` (LGPD filter, queued context, images), message queue, permission answers, session events → actions, desktop notifications |
| `useFlows` | flows: trigger cards, running steps (`$` here, text by Claude), waiting for turns |
| `useTickets` | open tickets and history for the project, status changes (tells Claude, fires flows, pushes to the database) |
| `useAgents` | agent list, picker, switching agent |
| `useFileEditor` | the .md editor overlay shared by agents, tickets and flows |
| `useLogsPanel` | log stream (docker or command), error selection, "investigate" |
| `useCodeEdit` | the code editor inside bubbles (permission, applied edit, code block) |
| `useWorkspace` | tabs, new conversation, undo, settings that restart idle sessions, saving config |

**Session events and later hooks.** `useSessions` is created before tickets and flows, but its
events must reach them. It calls `listeners` (`ticketsChanged`, `ticketEvent`, `turnEnd`), and
`useTickets` and `useFlows` fill those in on every render.

**Talking to Claude without sending a message.** Use
`dispatch({ type: "add-context", tabId, text })`. The text is prepended to the next message the
user sends. Undo, manual edits, ticket changes and secrets all use it, so Claude does not act on
stale information.

## Input routing (`ui/input/`)

`keyboard.ts` decides who gets a key, in this order:

1. key bursts (several keys arriving in one chunk) are split up;
2. ctrl+q and ctrl+c always work;
3. an open overlay takes every other key (`overlayKeys.ts`);
4. the bubble code editor, while it is open (`paneKeys.ts` `codeEditKeys`);
5. global shortcuts (^k ^g ^b ^l ^t ^n ^v, alt+1…9, ⇧tab, pgup/pgdn);
6. a pending permission request (y / Y / n / e);
7. the focused pane: input, chat, sidebar or logs (`paneKeys.ts`).

| File | Does |
|---|---|
| `keyboard.ts` | the order above, bracketed paste, F1 (read from raw stdin) |
| `paneKeys.ts` | keys per pane, `cycleFocus` |
| `overlayKeys.ts` | keys per overlay, ⏎ in one-line prompts |
| `composer.ts` | submit (`!shell`, `/command`, message or queue), ctrl+v paste, accepting a completion |
| `slashCommands.ts` | Phoenix A's own `/commands` |
| `palette.ts` | ctrl+k entries |
| `suggestions.ts` | `/` and `@` completion ranking (pure) |
| `actions.ts` | click action ids → actions |
| `mouse.ts` | drag-select and copy, wheel, clicks, window focus reports |

## Backends

- `claude/session.ts`: `claude -p` with stream-json in both directions. Permission requests
  arrive as `control_request can_use_tool` and are answered with `control_response`.
- **DeepSeek** (`providers/deepseek.ts`) is not a separate backend: it is the same Claude Code
  session with `ANTHROPIC_BASE_URL` pointed at DeepSeek's Anthropic-compatible API, so tools,
  permissions and resume behave as with Claude. The key comes from `$DEEPSEEK_API_KEY` or
  `~/.config/phoenix-a/deepseek.key` (mode 600, written by `/deepseek` or the model picker).
- **DeepClaude, the orchestrator** (`providers/orchestrator.ts`): Claude Sonnet (or Opus, chosen per tab as "DeepClaude Opus") plus the `deepseek`
  MCP (`mcp/deepseek.ts`, run with Deno) and a routing rule appended to the system prompt. phx
  wires both into the session itself (one `--mcp-config` shared with the tickets MCP), so it works
  the same on every machine. The text-only tools run without asking; `delegate_code` asks. Without
  Deno the orchestrator runs as plain Claude.
  `delegate_code` never touches the user's folder: the executor works in a git worktree under
  `~/.cache/deepseek/work/` made from the current state (uncommitted and untracked files
  included, `node_modules`/`.venv` linked), the MCP runs `test` there itself and keeps the result as
  `~/.cache/deepseek/patches/<id>.patch`; `apply_delegation` (asks) applies it with `git apply`.
  In a folder marked with `/work` (`lib/workProjects.ts`, per machine in
  `~/.local/state/phoenix-a/work.json`) `delegate_code` and `apply_delegation` are denied,
  because the executor sends code unmasked; the text tools mask first and stay on.
- **Model picker** (`/model`, the palette, or a click on the model in the status bar):
  `providers/models.ts` lists the choices and checks whether each backend can run;
  `ui/input/models.ts` opens it and applies a choice; "other…" accepts any model name.
- **Each tab has its own model** (`Tab.modelOverride`, saved per directory as `tabModels` in the
  config). This way one tab can talk to Claude, another to DeepSeek at the same time. Always ask
  `tabModel(tab, state, agentModel)` (in `state/reducer.ts`) which model a tab uses, so the
  session, the input placeholder, the status bar and the usage button agree.
- The session exposes `send`, `respond`, `interrupt`, `stop`, `subscribe`, typed as `Session` in
  `ui/app/types.ts`.
- `claude/edits.ts` has the edit-tool helpers: which file a tool writes, snapshots for undo,
  restoring a turn, and the editable field of a tool call.

## Recipes

**A new slash command**
1. Add `{ name, description }` to `LOCAL_COMMANDS` in `ui/app/commands.ts` (for completion).
2. Handle it in `ui/input/slashCommands.ts`. Put the real work in the feature hook it belongs to.
3. Optionally, add a palette entry in `ui/input/palette.ts` and a line in the help
   (`ui/overlays/simple.ts`).

**A new overlay**
1. Add its variant to `Overlay` in `ui/app/types.ts`.
2. Write a pure renderer in `ui/overlays/` and add it to the switch in `overlays/index.ts`. Put
   any data it needs in `OverlayContext`.
3. Handle its keys in `ui/input/overlayKeys.ts` and its buttons in `ui/input/actions.ts`.

**A new clickable thing**
Put `action: "mykind:<arg>"` on the segment or row and add `case "mykind"` to
`ui/input/actions.ts`. The hit map picks it up on its own.

**A new chat block type**
Add it to `Block` in `state/types.ts`, create or update it in `state/reducer.ts`, and draw it in
`view/chatRows.ts`.

## Debugging

- `CTUI_DEBUG=/tmp/phx.log phx` logs every key, focus change and notification decision as JSON
  lines.
- `CTUI_NO_KITTY=1` turns off the kitty keyboard protocol. `CTUI_INCR=1` turns on Ink's
  incremental rendering (off by default because it garbles row 1 with kitty).
- `XDG_CONFIG_HOME=<dir>` (and `CTUI_TICKETS=<dir>`) run with a throwaway config, agents, flows
  and tickets. Use them for UI tests that must not touch your real setup.

## Sync between computers

`lib/sync.ts` + `ui/hooks/useSync.ts`. Optional: on only when `~/.config/phoenix-a/neon.url` holds a
Neon Postgres connection string. Tables `settings` (key → JSON text), `files` (path, content, hash,
tombstone), `tickets` (uid, id, project, status, note content, machine), `secrets` and `machines`,
created on first use.

- Synced: `SYNCED_SETTINGS` (theme, default model, effort, details, agent, filter, tickets), the
  `.md` files of the global `agents/` and `flows/`, and the `tickets` table (the local
  ticket notes are its offline copy; open/status changes are also pushed right away). Tabs,
  sidebar, caches and conversations stay local.
- API key files (`lib/secrets.ts`: deepseek, sandbase, sandbase-b, bai) go to `secrets` encrypted
  with AES-256-GCM, key derived (scrypt) from the neon.url text: a database copy alone does not
  reveal them, and every computer must use the same neon.url. A key missing here is pulled, never
  deleted elsewhere; both changed → newer wins. Pulled files get mode 600.
- Merge is three-way against the last sync's state (`~/.local/state/phoenix-a/sync.json`): one side
  changed → it wins; both → newer wins, and for agents/flows the loser is kept as
  `<name> (conflict <machine>).md`. Tickets use `uid` as the key; two machines that took the same
  number are renumbered deterministically.
- When: on open, 3 s after a synced setting changes, when a local file changed (20 s local check),
  every 10 min while the window has focus, and right away when a ticket is opened or changes status.
  Neon suspends when idle, so no constant polling.
- `machines:` in a flow's frontmatter limits where it runs (`flowRunsOn`). `/sync`, `/sync name <x>`;
  `⟳` in the status bar (red "offline" on failure).
- The `-pooler` endpoint is PgBouncer: queries run with `prepare: false`.
- `SyncEngine` takes its folders, state file and store as `SyncEnv`; `lib/syncStore.ts` has the
  Postgres store and an in-memory one. `lib/sync.test.ts` runs two machines against one memory
  store (no network, no real config, no desktop trash).

## Data migration

`lib/migrate.ts` moves data written by the old Portuguese version to the English names, once.
Every rename is a pure, idempotent text transform, applied the same way to local files, to the sync
state (`sync.json`) and to the database, so after migrating sync sees nothing to move.

- `migrateLocal` runs from `main.tsx` at startup: the global `agentes/` and `orquestracao/` folders,
  untouched starter agents, flow and ticket frontmatter, per-machine state files, `config.json`, and
  the DeepSeek and triage MCP caches and config. A `layout` file in the state folder makes later
  starts cheap.
- `migrateProject` runs when a project's agents or flows are loaded (`.phoenix-a/` folders).
- `migrateRemote` runs at the start of a sync, guarded by a `_layout` row in the `settings` table.
  Machines on an older version no longer understand the migrated data, so all must be updated.
- `LAYOUT` is bumped when a migration step is added.

## Usage history (/spending)

`lib/usage.ts`: `useSessions` appends one line per answer to `~/.local/state/phoenix-a/usage.jsonl`
(model, provider, tokens, price when there is one, duration, machine, project). Sync uploads new
lines to the `usage` table (ids make re-uploads harmless). `/spending [days]` (`ui/input/reports.ts`)
reads every machine's rows from the database, or only the local file without one, and shows
`reportMarkdown(summarize(...))` as a Markdown message (`add-report`).

## HTTP requests (/req)

`lib/req.ts` parses `/req [METHOD] <url> [-H "K: V"]… [body]`, expands `$VAR` from the environment
(secrets set through the secrets popup), remembers the last base URL and request per project in
`~/.local/state/phoenix-a/req.json`, and formats the answer. `ui/input/req.ts` shows it with
`add-report`; the answer also goes to the model with the next message (`context`).

## Tests

`bun test`: `lib/sync.test.ts`, `lib/usage.test.ts`, `lib/migrate.test.ts`, `lib/req.test.ts` (the
last one starts a local `Bun.serve`).
