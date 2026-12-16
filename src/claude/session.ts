import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import readline from "node:readline";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { ticketsDir } from "../lib/tickets.js";
import { DEEPSEEK_ALLOWED_TOOLS, deepseekMcpServer } from "../providers/orchestrator.js";

import { StreamParser, type SessionEvent } from "./streamJson.js";

export { flattenContent } from "./streamJson.js";
export type { ContentBlock, McpServer, PlanLimits, SessionEvent, Usage } from "./streamJson.js";

/** A user message: plain text, or text plus images. */
export type UserContent =
  | string
  | ({ type: "text"; text: string } | { type: "image"; source: { type: "base64"; media_type: string; data: string } })[];

export interface SessionOptions {
  cwd: string;
  resume?: string;
  model?: string;
  effort?: string;
  chatMode?: boolean;
  /** Extra instructions appended to Claude Code's system prompt. */
  appendSystemPrompt?: string;
  /** Deny reading .env files. */
  protectSecrets?: boolean;
  /** Start the tickets MCP server so Claude records demands in the vault. */
  tickets?: boolean;
  /** Start the deepseek MCP (mcp/deepseek.ts), through which the orchestrator hands work to DeepSeek. */
  deepseekMcp?: boolean;
  /** Deny delegar_codigo and aplicar_delegacao: a work project, whose code must not go out unmasked. */
  noCodeDelegation?: boolean;
  /** Deny the Agent and Task tools, so this session cannot spawn a subagent. */
  noSubagents?: boolean;
  /** Environment for `claude` (e.g. pointing it at DeepSeek); default: ours. */
  env?: NodeJS.ProcessEnv;
}

const TICKETS_SERVER = fileURLToPath(new URL("../mcp/tickets.ts", import.meta.url));
const TICKET_TOOLS = ["ticket_abrir", "ticket_status", "ticket_listar"].map((t) => `mcp__tickets__${t}`);

export type PermissionDecision =
  | { behavior: "allow"; updatedInput: Record<string, unknown> }
  | { behavior: "deny"; message: string };

/**
 * One long-lived `claude -p` process speaking stream-json on stdin/stdout.
 * Permission prompts come back to us as `control_request` messages
 * because of `--permission-prompt-tool stdio`.
 */
export class ClaudeSession {
  private proc?: ChildProcessWithoutNullStreams;
  private listeners = new Set<(e: SessionEvent) => void>();
  /** The only reader of the stream-json shape (claude/streamJson.ts). */
  private parser = new StreamParser();
  private stderr = "";
  /** Processes we ended ourselves: their exit is not an error. */
  private stopped = new WeakSet<ChildProcessWithoutNullStreams>();
  /** Resolves when the process we stopped has actually exited. */
  private stoppedWait: Promise<void> = Promise.resolve();

  constructor(readonly options: SessionOptions) {}

  get running(): boolean {
    return this.proc !== undefined;
  }

  subscribe(listener: (e: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(content: UserContent): void {
    if (!this.proc) this.start();
    this.write({ type: "user", message: { role: "user", content } });
  }

  respond(requestId: string, decision: PermissionDecision): void {
    this.write({
      type: "control_response",
      response: { subtype: "success", request_id: requestId, response: decision },
    });
  }

  interrupt(): void {
    this.write({ type: "control_request", request_id: randomUUID(), request: { subtype: "interrupt" } });
  }

  stop(): void {
    const proc = this.proc;
    this.proc = undefined;
    if (!proc) {
      this.stoppedWait = Promise.resolve();
      return;
    }
    this.stopped.add(proc);
    const alreadyGone = proc.exitCode !== null || proc.signalCode !== null;
    this.stoppedWait = alreadyGone
      ? Promise.resolve()
      : new Promise((resolve) => {
          const timer = setTimeout(() => {
            proc.kill("SIGKILL");
            resolve();
          }, 1500);
          proc.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
    proc.stdin.end();
    proc.kill("SIGTERM");
  }

  /** Resolves once `stop()` has ended the process, so the session file can be put back safely. */
  whenStopped(): Promise<void> {
    return this.stoppedWait;
  }

  private start(): void {
    const { cwd, resume, model, effort, chatMode, appendSystemPrompt } = this.options;
    const args = [
      "-p",
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--permission-prompt-tool", "stdio",
    ];
    if (resume) args.push("--resume", resume);
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    if (appendSystemPrompt) args.push("--append-system-prompt", appendSystemPrompt);
    if (chatMode) args.push("--tools", "");
    // Keep the request prefix stable so provider-side caching can hit:
    // the per-machine sections (cwd, env, git status) move to the first user message,
    // and the system prompt is recorded once and resent verbatim on every turn and resume.
    args.push("--exclude-dynamic-system-prompt-sections", "--system-prompt-snapshot", "on");
    // One flag each: a second --mcp-config or --allowedTools would replace the first.
    const mcpServers: Record<string, unknown> = {};
    const allowed: string[] = [];
    if (this.options.tickets) {
      mcpServers.tickets = { command: process.execPath, args: ["run", TICKETS_SERVER], env: { CTUI_PROJECT: basename(cwd), CTUI_TICKETS: ticketsDir() } };
      allowed.push(...TICKET_TOOLS);
    }
    const deepseek = this.options.deepseekMcp ? deepseekMcpServer() : undefined;
    if (deepseek) {
      mcpServers.deepseek = deepseek;
      allowed.push(...DEEPSEEK_ALLOWED_TOOLS);
    }
    if (Object.keys(mcpServers).length) args.push("--mcp-config", JSON.stringify({ mcpServers }));
    if (allowed.length) args.push("--allowedTools", ...allowed);
    // One flag: a second --disallowedTools would replace the first.
    const denied: string[] = [];
    if (this.options.protectSecrets) denied.push("Read(./.env)", "Read(./.env.*)", "Read(**/.env)", "Read(**/.env.*)");
    if (this.options.noSubagents) denied.push("Agent", "Task");
    if (deepseek && this.options.noCodeDelegation) denied.push("mcp__deepseek__delegar_codigo", "mcp__deepseek__aplicar_delegacao");
    if (denied.length) args.push("--disallowedTools", ...denied);

    const proc = spawn("claude", args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: this.options.env ?? process.env });
    this.proc = proc;
    this.stderr = "";

    readline.createInterface({ input: proc.stdout }).on("line", (line) => {
      try {
        this.handle(JSON.parse(line));
      } catch {
        // Ignore non-JSON noise on stdout.
      }
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000);
    });
    proc.stdin.on("error", () => {});
    proc.on("error", (err) => {
      if (this.proc === proc) this.proc = undefined;
      this.emit({ type: "exit", code: null, error: `não foi possível iniciar o claude: ${err.message}` });
    });
    proc.on("exit", (code) => {
      const wasCurrent = this.proc === proc;
      if (wasCurrent) this.proc = undefined;
      if (this.stopped.has(proc)) return;
      if (wasCurrent || code !== 0) {
        this.emit({ type: "exit", code, error: code ? this.stderr.trim() || undefined : undefined });
      }
    });
  }

  private write(message: object): void {
    this.proc?.stdin.write(JSON.stringify(message) + "\n");
  }

  private emit(event: SessionEvent): void {
    for (const l of this.listeners) l(event);
  }

  private handle(msg: unknown): void {
    const { events, reply } = this.parser.parse(msg);
    if (reply) this.write(reply);
    for (const e of events) this.emit(e);
  }
}
