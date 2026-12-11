# claude-tui

A terminal chat UI for Claude, made for day-to-day backend work: Claude's edits, logs, stack
traces and your code in one window, with the mouse working everywhere.

It is built with TypeScript and [Ink](https://github.com/vadimdemedes/ink) and drives the Claude
Code CLI (`claude -p` with stream-json). It uses your existing Claude Code login, tools, MCP
servers and session history; there is no separate API key. The interface text is in Portuguese.

> Unofficial community project, not affiliated with or endorsed by Anthropic.

![Claude asks before editing; the diff is in its bubble](docs/screenshots/01-permissao.png)

## Contents

- [Run](#run)
- [Highlights](#highlights)
- [Everything else](#everything-else)
- [Log triage MCP (optional)](#log-triage-mcp-optional)
- [Keys](#keys)
- [Commands](#commands)
- [Configuration](#configuration)
- [How it works](#how-it-works)
- [Code layout](#code-layout)

## Run

```sh
git clone https://github.com/RobertoBarbosa-AurTTY/claude-tui
cd claude-tui
bun install
bun run src/main.tsx [directory]
```

To get a `claude-tui` command, put a small wrapper on your `PATH`:

```sh
printf '#!/bin/sh\nexec bun run "%s/src/main.tsx" "$@"\n' "$PWD" > ~/.local/bin/claude-tui
chmod +x ~/.local/bin/claude-tui
```

**You need:**
- [bun](https://bun.sh) and the `claude` CLI, logged in, on your `PATH`;
- a truecolor terminal (Alacritty, kitty, WezTerm…);
- a [Nerd Font](https://www.nerdfonts.com) for the icons. Without one, set `CTUI_PLAIN_ICONS=1`.

**Optional, on Linux/X11:**
- `xclip`, for copying and for pasting images;
- `imagemagick` (`magick`), for image thumbnails;
- `notify-send` and `xdotool`, for notifications;
- `gio`, to move deleted conversations to the trash;
- `docker`, for container logs.

## Highlights

### Edit Claude's code inside the bubble

Every code change Claude proposes or makes can be corrected in place. You don't need to copy it
anywhere.

- **Before it applies:** press `e` on the permission prompt, or click `✎ editar antes de aplicar`.
  `ctrl+s` saves and allows; Claude is told about your version.
- **After it applied:** expand the actions and click `✎ editar` on the diff. Saving rewrites that
  part of the file, and only if it did not change since.
- **Code blocks in answers:** click `✎ editar`. The block is marked "editado por você", and your
  version goes to Claude with your next message.

The editor has line numbers, syntax highlighting and auto-indent. `tab` indents and a click puts
the cursor where you clicked.

![Inline editor in a pending edit](docs/screenshots/02-editar-no-balao.png)

### Undo a turn

Files are snapshotted around each `Edit`/`Write`. `↶ desfazer` on a Claude turn restores them,
newest first. It works without git.

- A file that changed again since the edit is left alone, and you are told.
- Claude is told the files went back.
- Changes made through `Bash` are not covered.

![Undo on a finished turn](docs/screenshots/03-desfazer.png)

### Logs panel and clickable stack traces

`/logs <container>` follows `docker logs -f`; `/logs <command>` follows any command, such as
`/logs tail -f app.log`. The panel opens under the chat.

- Errors and warnings are coloured, and `só erros` filters to them.
- **Investigar** sends the selected error, or the last one, with its stack trace and the files it
  names, asking Claude for the root cause rather than the symptom.
- Code locations such as `src/services/pedidos.ts:10:18` become links in logs, tool output and
  answers. A click previews the code around that line, and `@` mentions it in your message.

![Logs panel](docs/screenshots/04-logs.png)
![Investigating an error from the log](docs/screenshots/05-investigar.png)

### Secrets and personal data filter (LGPD)

On by default; `/filtro` turns it off.

- Everything you send is masked first: tokens, JWTs, API keys, passwords in URLs and
  `key=value` pairs, values from the project's `.env` files, CPF, CNPJ, e-mail and phone numbers.
- Claude Code is also started with `Read(.env*)` denied, so Claude does not read secrets files.
- A notice shows how many items were masked.

### Rich answers

Claude is told the UI renders these, and uses them when they help:
- bordered tables and callouts (`> [!NOTE]`, `> [!WARNING]`…);
- bar charts (a ```` ```chart ```` block of `Label: number` lines);
- progress bars (a ```` ```progress ```` block of `Label: 45%` or `Label: 3/10` lines).

Claude Code's `/usage` report is drawn as cards with bars.

![Chart, table and progress bars](docs/screenshots/06-respostas-ricas.png)

### Paste screenshots

`ctrl+v` with an image in the clipboard attaches it to the message, and a thumbnail shows in your
bubble. Large images are re-encoded to stay under the API limit. To remove an attachment, press `⌫`
in an empty input or click `✕`.

![Pasted screenshot in the user bubble](docs/screenshots/07-imagem.png)

## Everything else

**Layout and navigation**
- **Welcome screen** with a small animated mascot: it breathes, blinks and waves while the chat
  is empty, and the timer stops as soon as the conversation starts.
- **Tabs per project directory**, restored on the next start: `alt+1…9`, `/aba <dir>`, or the `+`
  in the header.
- **Sidebar:**
  - the directory's conversations, resumable and searchable;
  - files in context, MCP servers and Claude's task list;
  - `«` minimizes it to an icon strip (expand, new conversation, search, conversations, and a plug
    that turns green when every MCP server is connected or red when one failed) and `^b` hides it;
  - the red trash icon on a conversation asks for confirmation, then moves it to the trash.
- **Bubbles:** yours on the right, Claude's on the left, with times and copy buttons. Tool calls
  fold into one line (`▸ 4 ações · Read ×3 · Edit ✓ 41s`), so only the answer shows; the diff of a
  pending edit always shows.
- **Mouse everywhere:** wheel scrolling, tabs, conversations, tool calls, permission keys,
  suggestions, palette items, copy/edit/undo buttons, the status bar and log lines.

**Status and alerts**
- **Plan usage in the status bar** (session and week). It comes from Claude Code's rate-limit
  events at no extra cost; click it for the full `/usage`.
- **Notifications:** when Claude finishes or asks for permission while the window is unfocused or
  the tab is in the background:
  - `notify-send` fires;
  - the window gets the X urgency hint, which tiling WMs such as bspwm show;
  - the tab gets a `●`.

**Cost and input**
- **Economical by default:** Sonnet, `--effort low`, and a system prompt asking for short,
  essential answers. `/modelo`, `/esforco` and `/detalhes` change this.
- **Input:**
  - multi-line with `shift+enter`, and history;
  - `@file` and `/command` completion; `/us` + Enter runs `/usage`, as in Claude Code;
  - `!command` runs a shell command and attaches its output to the next message;
  - messages queue while Claude works.
- **Agent and chat modes** (`shift+tab`); chat mode disables tools.

**Look**
- **Themes** (`ctrl+t`): onyx, tokyo, gruvbox. The terminal background follows the theme while the
  app runs (OSC 11) and is restored on exit.

![Welcome screen with the minimized sidebar](docs/screenshots/08-boas-vindas.png)

![The mascot](docs/screenshots/mascote.gif)

## Log triage MCP (optional)

Reading a big log just to find out which errors are in it costs a lot of Claude tokens. `mcp/triagem.ts`
is an MCP server that does that groundwork outside Claude, with free NVIDIA API models, so Claude
only investigates what is new:

- **`triar_log`** (`log` or `arquivo`, optional `projeto` and `local`): groups the errors by
  signature locally, has `nvidia/nemotron-3.5-bolt-e4b` rate severity and noise, and says which
  groups already have a note in your problems folder. 700 log lines become a list of a few groups.
- **`consultar_problemas`** (`erro`): semantic search over your Markdown problem notes with
  `nvidia/nemotron-3.5-embed-8b`, returning the cause and fix of the closest ones. The index is
  cached in `~/.cache/triagem/` and only changed notes are embedded again.
- **Fallback and local mode:** if NVIDIA fails, classification falls back to a local Ollama model
  (`qwen3:4b-instruct`, which fits a 6 GB GPU). With `local: true` nothing leaves the machine and
  the note lookup is skipped.
- **Masking:** everything is masked before it leaves the machine, with the same filter as the chat
  plus IPs, API keys, `*_PASSWORD=` values, unformatted CPF/CNPJ, NF-e keys and home paths. Add your
  own terms (company names, internal domains, people), one regex per line, to
  `~/.config/triagem/mascarar.txt`. Set `TRIAGEM_DUMP=/path/file.jsonl` to audit exactly what was sent.

Setup (needs [Deno](https://deno.com) and a free key from [build.nvidia.com](https://build.nvidia.com)):

```sh
mkdir -p ~/.config/triagem && (umask 077; echo "NVIDIA_API_KEY=nvapi-..." > ~/.config/triagem/env)
claude mcp add -s user triagem -- deno run -q --no-lock --node-modules-dir=none \
  --allow-read --allow-write=$HOME/.cache/triagem --allow-env \
  --allow-net=integrate.api.nvidia.com,localhost:11434 "$PWD/mcp/triagem.ts"
```

| Variable | Default |
|----------|---------|
| `TRIAGEM_NOTAS` | `~/Obsidian Vault/Claude/Problemas` (folder of `.md` problem notes) |
| `TRIAGEM_MODELO` / `TRIAGEM_EMBED` | `nvidia/nemotron-3.5-bolt-e4b` / `nvidia/nemotron-3.5-embed-8b` |
| `TRIAGEM_LOCAL_URL` / `TRIAGEM_LOCAL_MODELO` | `http://localhost:11434/v1` / `qwen3:4b-instruct` |

To make Claude use it, add to your `CLAUDE.md`: *before reading a big log, use `triagem.triar_log`;
before investigating an error, use `triagem.consultar_problemas`.*

## Keys

| Key | Action |
|-----|--------|
| `⏎` / `⇧⏎` | send / new line |
| `esc` | cancel the answer, close a panel or overlay |
| `tab` | cycle focus: input → sidebar → chat → logs |
| `⇧tab` | agent / chat mode |
| `s` `S` `n` `e` | permission: allow, always this session, deny, edit inside the bubble |
| `ctrl+s` | save the inline code editor |
| `ctrl+v` | paste an image (or text) from the clipboard |
| `ctrl+l` | open or focus the logs panel |
| `ctrl+k` | command palette |
| `ctrl+n` | new conversation |
| `ctrl+b` | show or hide the sidebar (`[` in the sidebar minimizes it) |
| `ctrl+t` | change theme |
| `alt+1…9` | switch tab |
| `pgup` / `pgdn` | scroll the chat |
| `F1` | help |
| `ctrl+q` | quit |

**In the sidebar:** `↑↓` move, `/` search, `d` delete. **In the logs panel:** `↑↓` select, `⏎`
investigate, `e` errors only, `c` clear, `x` close.

## Commands

| Command | What it does |
|---------|--------------|
| `/nova` | new conversation |
| `/logs <container or command>` | open the logs panel |
| `/filtro [on\|off]` | secrets and personal data filter |
| `/modelo <name>` | model for new messages (`sonnet`, `opus`, …) |
| `/esforco low\|medium\|high` | reasoning effort |
| `/detalhes` | show or fold tool steps |
| `/chat`, `/agente` | mode |
| `/aba <dir>`, `/fechar` | open or close a tab |
| `/tema`, `/painel`, `/ajuda`, `/sair` | theme, sidebar, help, quit |

Claude Code's own commands (`/usage`, `/context`, `/compact`, `/review`, …) pass through.

## Configuration

Settings persist in `~/.config/claude-tui/config.json` (`$XDG_CONFIG_HOME` is respected): theme,
sidebar, open tabs, model, effort, filter, last plan usage and the known slash commands.

| Variable | Effect |
|----------|--------|
| `CTUI_PLAIN_ICONS=1` | plain Unicode icons instead of Nerd Font glyphs |
| `CTUI_NO_KITTY=1` | do not enable the kitty keyboard protocol |
| `CTUI_DEBUG=/path/file.log` | log key, focus and notification events |
| `CTUI_INCR=1` | Ink incremental rendering (off by default: with the kitty protocol it garbles the first row in some terminals) |

## How it works

claude-tui starts one `claude -p --input-format stream-json --output-format stream-json
--permission-prompt-tool stdio` process per tab, resuming the stored session.

- **Events:** it renders the streamed events and answers `can_use_tool` permission requests itself.
  That is how the in-bubble editor can change an edit before it runs, through `updatedInput`.
- **History:** conversations are read from `~/.claude/projects/<dir>/<session>.jsonl`, the same
  files Claude Code uses, so sessions move freely between the two.
- **Rendering:** every frame is laid out into styled rows in plain TypeScript, then drawn by Ink.
  Clickable parts carry an action id, and SGR mouse reports are mapped onto them.

## Code layout

| Path | Role |
|------|------|
| `src/claude/session.ts` | spawns `claude -p`, parses stream-json, answers permission requests |
| `src/claude/history.ts` | lists and loads stored Claude Code sessions |
| `src/claude/diff.ts` | builds the diff shown for `Edit`/`Write` before they run |
| `src/state/` | app state and reducer |
| `src/text/` | styled segments, wrapping, Markdown, syntax highlighting, charts and tables |
| `src/view/chatRows.ts` | chat blocks → terminal rows (bubbles, tools, diffs, permission) |
| `src/view/codeEdit.ts` | the inline code editor |
| `src/view/logsRows.ts` | the logs panel |
| `src/view/mascot.ts` | the animated welcome mascot |
| `src/lib/` | terminal and mouse, clipboard, images, notifications, logs, secret masking, code links |
| `src/ui/` | Ink components, input editor, header, sidebar, status bar, icons |
| `mcp/triagem.ts` | optional MCP server for log triage with free models (Deno) |

`docs/mockup.png` is the first sketch of the idea.

## License

[MIT](LICENSE)
