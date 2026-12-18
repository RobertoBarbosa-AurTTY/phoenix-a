<p align="center">
  <img src="docs/screenshots/mascote.gif" alt="Phoenix A mascot" width="200">
</p>

<h1 align="center">Phoenix A</h1>

<p align="center">
  <b>A terminal chat UI for Claude Code, made for day-to-day backend work.</b><br>
  Claude's edits, logs, stack traces and your code in one window, with the mouse working everywhere.<br>
  The default model is an orchestrator: Claude decides and reviews, cheap work goes to DeepSeek, and it asks before changing your folder.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-d97757"></a>
  <img alt="Bun" src="https://img.shields.io/badge/runtime-bun-f3f4f6">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-7aa2f7">
  <img alt="Ink" src="https://img.shields.io/badge/UI-Ink-7fbf7f">
</p>

<p align="center">
  <sub>Unofficial community project, not affiliated with or endorsed by Anthropic.</sub>
</p>

<p align="center">
  <img src="docs/screenshots/01-permissao.png" alt="Claude asks before editing; the diff is in its bubble" width="900">
</p>

---

## Contents

- [Why](#why)
- [DeepClaude: orchestration, economy and autonomy](#deepclaude-orchestration-economy-and-autonomy)
- [Quick start](#quick-start)
- [Features](#features)
- [Log triage MCP (optional)](#log-triage-mcp-optional)
- [Keys and commands](#keys-and-commands)
- [Configuration](#configuration)
- [Another machine](#another-machine)
- [Upgrading from the Portuguese version](#upgrading-from-the-portuguese-version)
- [Troubleshooting](#troubleshooting)
- [How it works](#how-it-works)
- [Project structure](#project-structure)
- [License](#license)

## Why

Phoenix A drives the Claude Code CLI (`claude -p` with stream-json) and uses your existing Claude
Code login, tools, MCP servers and session history. There is no separate API key, and sessions move
freely between Phoenix A and Claude Code.

| | |
|---|---|
| ✎ **Edit inside the bubble** | fix Claude's code before or after it is applied, without copying it anywhere |
| ↶ **Undo a turn** | restore the files Claude changed, even without git |
| ▤ **Logs panel** | follow a container or command, click stack traces, send an error to Claude |
| ◆ **LGPD filter** | secrets and personal data are masked before anything is sent |
| ▦ **Rich answers** | tables, callouts, bar charts and progress bars rendered in the terminal |
| ▣ **Paste screenshots** | `ctrl+v` attaches an image, with a thumbnail in your bubble |
| ◔ **Economical by default** | Sonnet, low effort and short answers, with plan usage in the status bar |
| ◈ **Orchestrated by default** | Claude decides and reviews; DeepSeek does the cheap work in a copy of your repo, and your folder only changes when you approve ([details](#deepclaude-orchestration-economy-and-autonomy)) |

## DeepClaude: orchestration, economy and autonomy

Phoenix A runs on DeepClaude by default. Claude (Sonnet, or Opus chosen per tab) decides, plans and
reviews, while DeepSeek does the cheap work through the `deepseek` MCP that phx starts itself. phx
appends the routing rule to the system prompt, so the setup behaves the same on every machine; without
Deno it runs as plain Claude.

```
you
 └─> Claude (Sonnet, or Opus per tab): decide, plan, review
      └─> routing
           ├─> free text tools: summarize_document, extract
           └─> paid delegate_code, in a copy of the repo
                └─> real test, exit code
                     └─> diff
                          └─> your approval (apply_delegation)
                               └─> apply to your folder
```

### How work is routed

| Work | Tool | Cost | Asks you? |
| --- | --- | --- | --- |
| Summaries, docs, classifications | `summarize_document` | Free (200/day) | No |
| Extraction and lists | `extract` | Free (200/day) | No |
| Well-scoped code changes | `delegate_code` | Paid | Yes |
| Applying a patch | `apply_delegation` | n/a | Yes |
| Architecture, business rules, security-sensitive work, commits | Stays with Claude | n/a | n/a |

- `delegate_code` works on a git worktree copy of the repo and returns a patch, the diff and the real
  exit code of the test run there. Your folder does not change.
- A patch whose test failed is never applied; `discard_delegation` drops it.
- Only `apply_delegation` changes your folder, and it asks first. Level `pro` is accepted only after
  2 `flash` failures in the same project.

### Economy

- `ctrl+d` opens a panel with today's usage, what routing saved and the delegation success rate.
- `/trace` lists the latest calls with model, tokens and cost.
- `/economy` prunes old tool outputs on the free model.
- `summarize_document` and `extract` are free (200 calls per day each). `delegate_code` is paid
  credit, and the routing rule spends the free tools first.

### Autonomy and guard rails

- Runs without asking: `summarize_document`, `extract`, `discard_delegation`. They change nothing in
  your folder.
- Asks first: `delegate_code` (it costs money and sends code out) and `apply_delegation` (it changes
  your folder).
- `/work` marks a project as work. There `delegate_code` and `apply_delegation` are denied, because
  the executor sends code unmasked. `summarize_document` and `extract` still work, because they mask
  secrets and personal data before sending.

<!-- TODO screenshots: ctrl+d economy panel; permission card for delegate_code; test panel -->

## Quick start

**Requirements**

| | |
|---|---|
| [bun](https://bun.sh) | runtime |
| `claude` CLI | logged in and on your `PATH` |
| Truecolor terminal | Alacritty, kitty, WezTerm, Windows Terminal… |
| [Nerd Font](https://www.nerdfonts.com) | for the icons (the regular variant, not *Mono*); without one, set `CTUI_PLAIN_ICONS=1` |

**Install**

```sh
git clone https://github.com/RobertoBarbosa-AurTTY/phoenix-a
cd phoenix-a
bun install
bun run src/main.tsx [directory]
```

**Optional: a `phx` command**

```sh
printf '#!/bin/sh\nexec bun run "%s/src/main.tsx" "$@"\n' "$PWD" > ~/.local/bin/phx
chmod +x ~/.local/bin/phx
```

<details>
<summary><b>Optional tools (Linux)</b></summary>

| Tool | Used for |
|------|----------|
| `wl-clipboard` (`wl-paste`) | clipboard access on Wayland |
| `xclip` | clipboard access on X11 |
| `imagemagick` (`magick`) | image thumbnails |
| `notify-send`, `xdotool` | notifications and the window urgency hint |
| `gio` | moving deleted conversations to the trash |
| `docker` | container logs |

</details>

## Features

### Edit Claude's code inside the bubble

Every code change Claude proposes or makes can be corrected in place.

- **Before it applies:** press `e` on the permission prompt, or click `✎ edit before applying`.
  `ctrl+s` saves and allows, and Claude is told about your version.
- **After it applied:** expand the actions and click `✎ edit` on the diff. Saving rewrites that
  part of the file, and only if it did not change since.
- **Code blocks in answers:** click `✎ edit`. The block is marked "edited by you", and your
  version goes to Claude with your next message.

The editor has line numbers, syntax highlighting and auto-indent; `tab` indents and a click places
the cursor.

<img src="docs/screenshots/02-editar-no-balao.png" alt="Inline editor in a pending edit" width="900">

### Undo a turn

Files are snapshotted around each `Edit`/`Write`. `↶ undo` on a Claude turn restores them,
newest first, and Claude is told the files went back.

- A file that changed again since the edit is left alone, and you are told.
- Changes made through `Bash` are not covered.

<img src="docs/screenshots/03-desfazer.png" alt="Undo on a finished turn" width="900">

### Custom agents

Pick how Claude works with you: click the `◎ default ▾` button in the status bar, press `ctrl+g` or
type `/agents`. Three agents come ready, and you can add your own:

| Agent | Behaviour |
|---|---|
| **Focus** | does exactly what was asked, one task at a time, one-line summary at the end |
| **Analytical** | investigates first: symptom, hypotheses, evidence, root cause and trade-offs; no edits without your OK |
| **Tutor** | explains the why and gives hints instead of the answer; you write the code |

Each agent is a Markdown file in `~/.config/phoenix-a/agents/`. A project can add or override
agents in `.phoenix-a/agents/`. Its body is appended to Claude Code's system prompt, and the
optional frontmatter sets the model and effort:

```markdown
---
name: Reviewer
description: reviews the diff like a senior
model: opus      # optional
effort: high     # optional
---
You are in REVIEWER mode. …
```

In the list, `e` opens the selected agent's `.md` in the built-in editor (`ctrl+s` saves) and `n`
creates a new one. A change applies from the next message, and the conversation is kept.
`/agents focus` switches directly, and `/agents default` goes back to the default concise style.

### Demand tickets in Obsidian

Instead of saving everything as memory, Claude keeps one note per **demand** in your Obsidian vault
(`<vault>/Claude/Tickets`), holding only the scope and the solution, and saves every ticket in the
**tickets table of the sync database** (the note is the offline copy and the Obsidian view):

```markdown
---
id: 12
uid: 0b9a…              # stable id in the database
status: done            # open | done | cancelled
project: orders-api
created: 2026-12-11T14:02
updated: 2026-12-11T14:40
delivered: 2026-12-11T14:40  # stamped when it becomes done
duration_min: 38
tags: [ticket]
---
# Token expires too early

**Scope:** the JWT expires after 5 min; it should last 1h.

**Solution:** expiresIn 1h in src/auth.ts:42.
```

Phoenix A starts a small MCP server (`src/mcp/tickets.ts`) with every session, and its tools
are allowed without a prompt. When you ask for a concrete piece of work, Claude checks the open
tickets, opens one if none covers it, and marks it `done` with the solution in one sentence
when it is done (or `cancelled` with the reason). Questions and chit-chat get no ticket, and Claude
is told not to write other notes about the demand.

The sidebar lists the project's open tickets and, right below **new conversation**, the recent
history (done and cancelled; click one to open it in the panel). Click an open ticket
or type `/tickets` to open the panel:
`d` marks it done, `c` cancels, `r` reopens (each asks for an optional one-line solution or reason),
`⏎` opens the note in the built-in editor, `n` opens a ticket yourself and `tab` switches between
**open** and **history** (the whole history of done and cancelled tickets, newest first;
nothing is pruned). Claude is told about the changes you make.
The top of the panel shows your **delivery time** for the project: the average and the median
from opening to `done`, so you can see how long a demand takes you. It is wall-clock time,
so a ticket left open overnight counts the night; the median keeps one of those from skewing it. `/tickets off` turns the feature off.
Obsidian is optional: the notes go to `~/Obsidian Vault` or `~/Documents/Obsidian Vault` when one
exists, otherwise to `~/.local/share/phoenix-a/tickets`. Set `CTUI_TICKETS` to use another folder.
With `/sync` configured, every open/status change also goes straight to the Neon `tickets` table;
the next sync brings the other machines' tickets down as notes (a hand edit in Obsidian is kept).

### Flows: rules and flows for every agent

Define once how work must be done, and every agent follows it. Each item is a Markdown file in
`~/.config/phoenix-a/flows/` (or `.phoenix-a/flows/` in a project, which wins
over a global file with the same name). `when` says when it applies:

| `when` | What happens |
|---|---|
| `always` | a **rule**: the text goes into the system prompt of every agent |
| `ticket-done`, `ticket-opened`, `ticket-cancelled` | a **flow** that runs after that ticket event |
| `manual` | a flow you run from the list or with `/flows <name>` |

A flow is a list of steps. A step starting with `$` is a command Phoenix A runs itself, and the
flow stops at the first one that fails. Any other step is an instruction Claude carries out:

```markdown
---
name: Delivery
description: tests, commit and push when a demand is done
when: ticket-done
---
- $ bun test
- Commit this demand's changes as Conventional Commits, citing the ticket.
- $ git push
```

When the event happens, a card appears in the chat with the steps and `▶ run` / `skip`;
nothing runs until you confirm. The card shows each step as it runs. If a command fails, the
output goes to Claude to fix the cause, and `↻ run again from the failed step` continues from the step that failed.
Consecutive instructions go to Claude as one turn. Claude is told which flows exist, so it does
not run their steps on its own when it finishes a ticket.

`/flows` (or `ctrl+k` → Flows) lists them: `⏎` runs a flow now, `e` edits the
`.md` in the built-in editor and `n` creates one. An example `delivery.md` comes with
`when: manual`; switch it to `ticket-done` to turn it on.

### Logs panel and clickable stack traces

`/logs <container>` follows `docker logs -f`; `/logs <command>` follows any command, such as
`/logs tail -f app.log`. The panel opens under the chat.

- Errors and warnings are coloured, and `errors only` filters to them.
- **Investigate** sends the selected error (or the last one) with its stack trace and the files it
  names, asking Claude for the root cause rather than the symptom.
- Code locations such as `src/services/orders.ts:10:18` become links in logs, tool output and
  answers. A click previews the code, and `@` mentions it in your message.

| Following a log | Investigating an error |
|:---:|:---:|
| <img src="docs/screenshots/04-logs.png" alt="Logs panel" width="440"> | <img src="docs/screenshots/05-investigar.png" alt="Investigating an error from the log" width="440"> |

### Secrets and personal data filter (LGPD)

On by default; `/filter` turns it off.

- Everything you send is masked first: tokens, JWTs, API keys, passwords in URLs and `key=value`
  pairs, values from the project's `.env` files, CPF, CNPJ, e-mail and phone numbers.
- Claude Code is started with `Read(.env*)` denied, so Claude does not read secrets files.
- A notice shows how many items were masked.
- **Secrets Claude needs to use:** `/secret NAME` opens a popup with masked input. The value goes
  only into the environment of the `claude` process, in memory and never on disk, and Claude is told
  to use `$NAME` without printing it. If the value later shows up in a message, it is masked as
  `‹SECRET:NAME›`. Output of commands Claude runs is not filtered, so `echo $NAME` would still
  reveal it. The value is gone when the app closes.

### Rich answers and screenshots

Claude is told the UI renders these, and uses them when they help: bordered tables, callouts
(`> [!NOTE]`, `> [!WARNING]`…), bar charts (a ```` ```chart ```` block of `Label: number` lines) and
progress bars (a ```` ```progress ```` block of `Label: 45%` or `Label: 3/10` lines). Claude Code's
`/usage` report is drawn as cards with bars.

`ctrl+v` with an image in the clipboard attaches it, with a thumbnail in your bubble. Large images
are re-encoded to stay under the API limit; `⌫` in an empty input or `✕` removes an attachment.

| Charts, tables and progress | A pasted screenshot |
|:---:|:---:|
| <img src="docs/screenshots/06-respostas-ricas.png" alt="Chart, table and progress bars" width="440"> | <img src="docs/screenshots/07-imagem.png" alt="Pasted screenshot in the user bubble" width="440"> |

### Layout and everything else

- **Welcome screen** with a small animated mascot that breathes, blinks and waves while the chat
  is empty; the timer stops as soon as the conversation starts.
- **Tabs per project directory**, restored on the next start: `alt+1…9`, `/tab <dir>`, or the `+`
  in the header; the `✕` next to a tab (or `/close`) closes it.
- **Sidebar** with "new conversation" (conversations are disposable: there is no list to go back to, and every start is a fresh one), the project's recent ticket history, files in context, MCP
  servers and Claude's task list; `^b` shows or hides it.
- **Bubbles:** yours on the right, Claude's on the left, with times. Code blocks and commands
  (Bash calls and `!` shell lines) have a copy button; for any other text, drag to select. Tool calls
  fold into one line (`▸ 4 actions · Read ×3 · Edit ✓ 41s`); the diff of a pending edit always shows.
- **Mouse everywhere:** wheel scrolling, tabs, conversations, tool calls, permission keys,
  suggestions, palette items, buttons, the status bar and log lines.
- **Select to copy:** drag over the chat to highlight text; releasing the button copies it.
  It works while Claude is answering, and bubble borders are left out.
- **Usage in the status bar:** context and token counters update on every API call, so they move
  during long agent turns. Plan usage (session and week) comes from Claude Code's rate-limit events
  at no extra cost, which arrive once per answer; click it for the full `/usage`. The cache-hit
  percentage is the share of prompt tokens the provider served from its cache.
- **History pruning (`/economy`, on by default):** SandBase free has no prompt cache, so each turn
  resends the conversation. Tool outputs older than the last two turns become a one-line note when
  they are longer than 2000 characters. Paid DeepSeek also goes through the local proxy, in
  `auto` mode: usage/cost is tracked in real time (one JSON line per model call — tokens, cache
  hit, USD — in `~/.local/state/phoenix-a/proxy.jsonl`), and pruning only starts after a call that
  found the prompt cache cold (`cache_read_input_tokens` 0), so a warm cache is never broken.
  Claude does not use the proxy.
  - `GET /_proxy/cost` returns the running totals (calls, tokens, cache-hit %, USD, per model, last calls).
  - `GET /_proxy/mode` reads and `POST /_proxy/mode` with `{"mode":"monitor"}`, `{"mode":"auto"}`
    or `{"mode":"prune"}` switches pruning at runtime. In `auto` the reply also carries
    `pruning`, whether the next prompt will be cut. The port is the local one Phoenix A gave to Claude
    (`ANTHROPIC_BASE_URL`); the proxy only listens on 127.0.0.1.
- **Free daily cap:** on SandBase free the status bar shows `free N/200` for the UTC day (resets at
  21:00 in Brasília). At 200 the next message is refused. A free agent cannot spawn a subagent.
  With `/sync` configured, this count also lives in the Neon `free_usage` table (one row per day and
  machine), so it survives a reinstall and the bar counts every computer's requests together.
- **Notifications** when Claude finishes or asks for permission while the window is unfocused or
  the tab is in the background: `notify-send`, the X urgency hint (shown by tiling WMs such as
  bspwm) and a `●` on the tab.
- **Input:** multi-line with `shift+enter`, history, `@file` and `/command` completion (`/us` +
  Enter runs `/usage`), `!command` to attach a shell command's output. Messages sent while Claude works wait in a queue,
  shown greyed out at the end of the chat, and go out when the answer ends or the session stops.
- **Agent and chat modes** (`shift+tab`); chat mode disables tools.
- **Themes** (`ctrl+t`): onyx, tokyo, gruvbox. The terminal background follows the theme while the
  app runs (OSC 11) and is restored on exit.

<img src="docs/screenshots/08-boas-vindas.png" alt="Welcome screen with the minimized sidebar" width="900">

## Log triage MCP (optional)

Reading a big log just to find out which errors are in it costs a lot of Claude tokens.
`mcp/triage.ts` is an MCP server that does that groundwork outside Claude, with free NVIDIA API
models, so Claude only investigates what is new. In a test, 700 log lines became a list of 5 groups.

| Tool | What it does |
|------|--------------|
| `triage_log` | groups the errors by signature locally, rates severity and noise with `nvidia/nemotron-3.5-bolt-e4b`, and says which groups already have a note in your problems folder. Takes `log` or `file`, plus optional `project` and `local` |
| `search_problems` | semantic search over your Markdown problem notes with `nvidia/nemotron-3.5-embed-8b`, returning the cause and fix of the closest ones. The index is cached in `~/.cache/triage/` |

- **Fallback and local mode:** if NVIDIA fails, classification falls back to a local Ollama model
  (`qwen3:4b-instruct`, which fits a 6 GB GPU). With `local: true` nothing leaves the machine.
- **Privacy:** everything is masked before it leaves the machine, with the chat's filter plus IPs,
  API keys, `*_PASSWORD=` values, unformatted CPF/CNPJ, NF-e keys and home paths. Put your own
  terms (company names, internal domains, people), one regex per line, in
  `~/.config/triage/mask.txt`. `TRIAGE_DUMP=/path/file.jsonl` records exactly what was sent.

**Setup** (needs [Deno](https://deno.com) and a free key from [build.nvidia.com](https://build.nvidia.com)):

```sh
mkdir -p ~/.config/triage && (umask 077; echo "NVIDIA_API_KEY=nvapi-..." > ~/.config/triage/env)
claude mcp add -s user triage -- deno run -q --no-lock --node-modules-dir=none \
  --allow-read --allow-write=$HOME/.cache/triage --allow-env \
  --allow-net=integrate.api.nvidia.com,localhost:11434 "$PWD/mcp/triage.ts"
```

Then add to your `CLAUDE.md`: *before reading a big log, use `triage.triage_log`; before
investigating an error, use `triage.search_problems`.*

<details>
<summary><b>Environment variables</b></summary>

| Variable | Default |
|----------|---------|
| `TRIAGE_NOTES` | `~/Obsidian Vault/Claude/Problemas` (folder of `.md` problem notes) |
| `TRIAGE_MODEL` | `nvidia/nemotron-3.5-bolt-e4b` |
| `TRIAGE_EMBED` | `nvidia/nemotron-3.5-embed-8b` |
| `TRIAGE_LOCAL_URL` | `http://localhost:11434/v1` |
| `TRIAGE_LOCAL_MODEL` | `qwen3:4b-instruct` |
| `TRIAGE_DUMP` | unset; a file path records every request sent to NVIDIA |

</details>

## Keys and commands

<details open>
<summary><b>Keys</b></summary>

| Key | Action |
|-----|--------|
| `⏎` / `⇧⏎` | send / new line |
| `esc` | cancel the answer, close a panel or overlay |
| `tab` | cycle focus: input → sidebar → chat → logs |
| `⇧tab` | agent / chat mode |
| `y` `Y` `n` `e` | permission: allow, always this session, deny, edit inside the bubble |
| `ctrl+s` | save the inline code editor |
| `ctrl+v`, `ctrl+shift+v` or `alt+v` | paste an image (or text) from the clipboard (`alt+v` when Windows Terminal swallows `ctrl+v`) |
| `ctrl+l` | open or focus the logs panel |
| `ctrl+k` | command palette |
| `ctrl+g` | agents: choose, edit or create |
| `ctrl+n` | new conversation |
| `ctrl+b` | show or hide the sidebar |
| `ctrl+t` | change theme |
| `alt+1…9` | switch tab |
| `pgup` / `pgdn` | scroll the chat |
| `r` (chat focused) | reply to the selected message, WhatsApp-style |
| `F1` | help |
| `ctrl+q` | quit |

**In the chat:** `↑↓` move across messages and tools, `⏎` opens a tool or replies to a message, `r` replies.
**In the sidebar:** `↑↓` move, `/` search, `d` delete.
**In the logs panel:** `↑↓` select, `⏎` investigate, `e` errors only, `c` clear, `x` close.

</details>

<details open>
<summary><b>Commands</b></summary>

| Command | What it does |
|---------|--------------|
| `/new` | new conversation |
| `/logs <container or command>` | open the logs panel |
| `/filter [on\|off]` | secrets and personal data filter |
| `/work [on\|off]` | marks this project as work: the orchestrator cannot send its code to DeepSeek (`delegate_code` off) |
| `/secret <NAME>` | type a password or token in a popup; Claude gets only `$NAME` |
| `/flows [name]` | rules and flows for every agent; with a name, runs that flow |
| `/tickets [all\|on\|off]` | demand tickets panel (open, or the full history with `all`), or turn tickets on or off |
| `/economy [on\|off]` | prune old tool outputs on the free model; Claude and paid DeepSeek stay intact |
| `/agents [name]` | choose an agent, or open the list to edit their `.md` |
| `/model <name>` | model for new messages (`sonnet`, `opus`, …) |
| `/deepclaude pro`, `/deepclaude flash` | DeepClaude on this tab |
| `/effort low\|medium\|high` | reasoning effort |
| `/details` | show or fold tool steps |
| `/chat`, `/agent` | mode |
| `/tab <dir>`, `/close` | open or close a tab |
| `/theme`, `/sidebar`, `/help`, `/quit` | theme, sidebar, help, quit |

Claude Code's own commands (`/usage`, `/context`, `/compact`, `/review`, …) pass through.

</details>

## Configuration

Settings persist in `~/.config/phoenix-a/config.json` (`$XDG_CONFIG_HOME` is respected): theme,
sidebar, open tabs, model, effort, filter, history pruning, last plan usage and the known slash commands.

| Variable | Effect |
|----------|--------|
| `CTUI_TICKETS=/path` | folder for demand tickets (default `<vault>/Claude/Tickets`, or `~/.local/share/phoenix-a/tickets` without a vault) |
| `CTUI_PLAIN_ICONS=1` | plain Unicode icons instead of Nerd Font glyphs |
| `CTUI_NO_KITTY=1` | do not enable the kitty keyboard protocol |
| `CTUI_DEBUG=/path/file.log` | log key, focus and notification events |
| `CTUI_INCR=1` | Ink incremental rendering (off by default: with the kitty protocol it garbles the first row in some terminals) |

## Another machine

The code travels through git; the application's own `/sync` (Neon) does **not** carry code —
it syncs `config.json` globals, `agents/`, `flows/`, the `tickets` table and the usage history.

```sh
git clone https://github.com/RobertoBarbosa-AurTTY/phoenix-a   # first time
git pull                                                      # later
bun install
bun test
```

Per-machine, not in the repository:

| Kept local | How to set it up |
|------------|------------------|
| `~/.config/phoenix-a/deepseek.key` | `/deepseek` (the key is validated on save) |
| `~/.config/phoenix-a/sandbase.key` | `/sandbase` |
| `~/.config/phoenix-a/neon.url` | `/sync` (connection URL for the shared database) |
| `~/.config/phoenix-a/config.json` | written by the app; global settings merge through `/sync` |

## Upgrading from the Portuguese version

Earlier versions of Phoenix A had a Portuguese interface and stored data under Portuguese names.
The data moves to the English names on its own (`src/lib/migrate.ts`); there are no aliases for the
old commands or names.

- **On the first start**, local data migrates: the `agentes/` and `orquestracao/` folders become
  `agents/` and `flows/` (also a project's `.phoenix-a/` folders, when the project is opened), the
  untouched starter agents are replaced by the English ones, flow frontmatter (`quando:` → `when:`,
  `maquinas:` → `machines:`), ticket notes (`pendente`/`finalizado`/`cancelado` →
  `open`/`done`/`cancelled`, plus their frontmatter keys and labels), `config.json`, the per-machine
  state files, and the DeepSeek and triage MCP caches (`~/.cache/triagem` → `~/.cache/triage`,
  `~/.config/triagem` → `~/.config/triage`, with `mascarar.txt` → `mask.txt` and the variable
  names inside its `env` file).
- **On the first `/sync`**, the shared database migrates the same way, once.
- **Update every machine.** Once one machine has migrated the shared data, older versions no longer
  understand it.
- **Environment variables** you set yourself in your shell profile must be renamed by hand:
  `PHX_NOTAS_DIR` → `PHX_NOTES_DIR`, `DEEPSEEK_MCP_MODELO` → `DEEPSEEK_MCP_MODEL`,
  `DEEPSEEK_MCP_PRO_LIVRE` → `DEEPSEEK_MCP_PRO_FREE`, and `TRIAGEM_*` → `TRIAGE_*`
  (`TRIAGE_NOTES`, `TRIAGE_MODEL`, `TRIAGE_LOCAL_MODEL`, …).
- **Triage MCP:** if you registered it as `triagem`, remove it (`claude mcp remove -s user triagem`)
  and add it again as shown in [Log triage MCP](#log-triage-mcp-optional): the old registration only
  allows writing to `~/.cache/triagem`.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Panels and bubbles are navy blue | the terminal does not announce truecolor, so the theme falls back to 256 colours. Windows Terminal supports it but does not set the variable: `export COLORTERM=truecolor` (for example in the wrapper or your shell profile) |
| Icons are tiny or squeezed | use the regular Nerd Font variant (e.g. `JetBrainsMono Nerd Font`), not the *Mono* one (`JetBrainsMono NF`), which shrinks each icon to one cell |
| A strip on the right is not filled | that is the terminal's padding and scrollbar; in Windows Terminal set `"padding": "0"` and `"scrollbarState": "hidden"` on the profile |
| Pasting an image does nothing | install `wl-clipboard` on Wayland or `xclip` on X11, copy the image in another app, then use `ctrl+v`, `ctrl+shift+v` or `alt+v` in Phoenix A. In Windows Terminal, `ctrl+v` is bound to the terminal's own paste and is not sent when the clipboard holds only an image: use `alt+v`. `ctrl+c` interrupts the current answer, clears a non-empty input, or exits when the input is empty |

## How it works

Phoenix A starts one `claude -p --input-format stream-json --output-format stream-json
--permission-prompt-tool stdio` process per tab, resuming the stored session.

- **Events:** it renders the streamed events and answers `can_use_tool` permission requests itself.
  That is how the in-bubble editor can change an edit before it runs, through `updatedInput`.
- **History:** conversations are read from `~/.claude/projects/<dir>/<session>.jsonl`, the same
  files Claude Code uses.
- **Rendering:** every frame is laid out into styled rows in plain TypeScript, then drawn by Ink.
  Clickable parts carry an action id, and SGR mouse reports are mapped onto them.

## Project structure

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the pieces fit together and recipes for
adding commands, overlays and backends.

```
src/
├── main.tsx              entry point: config, initial state, render
├── claude/
│   ├── session.ts        spawns `claude -p`, parses stream-json, answers permission requests
│   ├── history.ts        lists and loads stored Claude Code sessions
│   ├── diff.ts           builds the diff shown for Edit/Write before they run
│   └── edits.ts          edit-tool helpers: snapshots, undo, the editable field of a tool call
├── providers/            model backends: DeepSeek, SandBase free model, model picker list
├── proxy/                local proxy in front of SandBase and paid DeepSeek; prunes old tool outputs, tracks cost and cache hit
├── state/                app state and reducer
├── text/                 styled segments, wrapping, Markdown, highlighting, charts, tables
├── view/                 chat bubbles, inline code editor, logs panel, mascot, selection → rows
├── lib/                  terminal and mouse, clipboard, images, notifications, logs, masking,
│                         agents, flows, tickets, config, history pruning, sync,
│                         migration from the Portuguese layout (migrate.ts)
└── ui/
    ├── App.tsx           composition root: controller + screen + keyboard + mouse
    ├── app/              controller (wires the hooks), screen layout, hit map, keys, types
    ├── hooks/            one hook per feature: sessions, flows, tickets, agents, logs,
    │                     code editor, file editor, workspace (tabs/conversations/settings)
    ├── input/            keyboard and mouse routing, slash commands, palette, completion
    ├── overlays/         pure renderers for modal boxes (palette, agents, tickets, flows…)
    └── chrome.ts …       header, status bar, input box, sidebar, icons, line editor
mcp/
└── triage.ts             optional MCP server for log triage with free models (Deno)
docs/
├── ARCHITECTURE.md       layers, data flow, state, input routing, recipes
├── screenshots/          the images in this README
└── mockup.png            the first sketch of the idea
```

## License

[MIT](LICENSE)
