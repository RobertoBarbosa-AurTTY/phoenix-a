import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import readline from "node:readline";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { ticketsDir } from "../lib/tickets.js";
import type { ModelTokens } from "../providers/deepseek.js";
import { DEEPSEEK_ALLOWED_TOOLS, deepseekMcpServer } from "../providers/orchestrator.js";

/** A content block of an assistant message, as Claude Code reports it. */
export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: string; [key: string]: unknown };

export interface McpServer {
  name: string;
  status: string;
}

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** Normalized events the UI consumes; the raw stream-json is handled only here. */
export type SessionEvent =
  | { type: "init"; sessionId: string; model: string; mcpServers: McpServer[]; slashCommands: string[] }
  | { type: "thinking" }
  | { type: "message-start"; contextTokens: number }
  | { type: "usage"; usage: Usage }
  | { type: "text-start"; key: string }
  | { type: "text-delta"; key: string; text: string }
  | { type: "tool-start"; id: string; name: string; messageId?: string }
  | { type: "assistant"; messageId: string; content: ContentBlock[]; streamed: boolean }
  | { type: "tool-result"; toolUseId: string; text: string; isError: boolean }
  | {
      type: "permission";
      requestId: string;
      toolName: string;
      toolUseId: string;
      input: Record<string, unknown>;
      description?: string;
    }
  | {
      type: "result";
      sessionId: string;
      isError: boolean;
      text?: string;
      usage: Usage;
      contextWindow?: number;
      /** Tokens per model in this turn only, subagents and background calls included. */
      turnTokens?: Record<string, ModelTokens>;
    }
  | { type: "exit"; code: number | null; error?: string }
  | { type: "limits"; limits: PlanLimits };

/** Plan usage from Claude Code's rate_limit_event (0–1 utilization; resets in epoch seconds). */
export interface PlanLimits {
  session?: number;
  week?: number;
  sessionResets?: number;
  weekResets?: number;
  at: number;
}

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
  private messageId = "";
  /** Claude Code's `modelUsage` adds up over the whole process: the last totals, to get each turn's share. */
  private modelTotals: Record<string, ModelTokens> = {};
  private streamed = new Set<string>();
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

  // The stream-json format is not typed by the CLI, so this reads it defensively.
  private handle(msg: any): void {
    // Messages from subagents carry a parent_tool_use_id; only the main thread is shown.
    if (msg.parent_tool_use_id && msg.type !== "control_request") return;

    switch (msg.type) {
      case "system":
        if (msg.subtype === "init") {
          this.emit({
            type: "init",
            sessionId: msg.session_id,
            model: msg.model ?? "",
            mcpServers: msg.mcp_servers ?? [],
            slashCommands: msg.slash_commands ?? [],
          });
        } else if (msg.subtype === "thinking_tokens") {
          this.emit({ type: "thinking" });
        }
        return;

      case "stream_event":
        return this.handleStream(msg.event);

      case "assistant":
        this.emit({
          type: "assistant",
          messageId: msg.message?.id ?? "",
          content: msg.message?.content ?? [],
          streamed: this.streamed.has(msg.message?.id),
        });
        return;

      case "user": {
        const content = msg.message?.content;
        if (!Array.isArray(content)) return;
        for (const block of content) {
          if (block.type !== "tool_result") continue;
          this.emit({
            type: "tool-result",
            toolUseId: block.tool_use_id,
            text: flattenContent(block.content),
            isError: Boolean(block.is_error),
          });
        }
        return;
      }

      case "control_request":
        if (msg.request?.subtype === "can_use_tool") {
          this.emit({
            type: "permission",
            requestId: msg.request_id,
            toolName: msg.request.tool_name,
            toolUseId: msg.request.tool_use_id ?? "",
            input: msg.request.input ?? {},
            description: msg.request.description,
          });
        } else {
          // Unknown control request: answer so the CLI does not hang.
          this.write({
            type: "control_response",
            response: { subtype: "error", request_id: msg.request_id, error: "unsupported" },
          });
        }
        return;

      case "rate_limit_event": {
        const w = msg.rate_limit_info?.unifiedWindows ?? {};
        this.emit({
          type: "limits",
          limits: {
            session: w.five_hour?.utilization,
            week: w.seven_day?.utilization,
            sessionResets: w.five_hour?.resetsAt,
            weekResets: w.seven_day?.resetsAt,
            at: Date.now(),
          },
        });
        return;
      }

      case "result": {
        const totals = (msg.modelUsage ?? {}) as Record<string, ModelTokens & { contextWindow?: number }>;
        const models = Object.values(totals);
        const turnTokens: Record<string, ModelTokens> = {};
        for (const [name, u] of Object.entries(totals)) {
          const prev = this.modelTotals[name] ?? {};
          const d = (k: keyof ModelTokens) => Math.max(0, (u[k] ?? 0) - (prev[k] ?? 0));
          turnTokens[name] = { inputTokens: d("inputTokens"), outputTokens: d("outputTokens"), cacheReadInputTokens: d("cacheReadInputTokens"), cacheCreationInputTokens: d("cacheCreationInputTokens") };
        }
        this.modelTotals = totals;
        this.emit({
          type: "result",
          sessionId: msg.session_id,
          isError: Boolean(msg.is_error),
          text: typeof msg.result === "string" ? msg.result : undefined,
          usage: msg.usage ?? {},
          contextWindow: models.find((m) => m.contextWindow)?.contextWindow,
          turnTokens,
        });
        return;
      }
    }
  }

  private handleStream(ev: any): void {
    switch (ev?.type) {
      case "message_start": {
        this.messageId = ev.message?.id ?? "";
        const u: Usage = ev.message?.usage ?? {};
        const contextTokens =
          (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        this.emit({ type: "message-start", contextTokens });
        return;
      }
      case "content_block_start": {
        const block = ev.content_block;
        if (block?.type === "text") {
          this.streamed.add(this.messageId);
          this.emit({ type: "text-start", key: `${this.messageId}:${ev.index}` });
        } else if (block?.type === "tool_use") {
          this.emit({ type: "tool-start", id: block.id, name: block.name, messageId: this.messageId });
        } else if (block?.type === "thinking") {
          this.emit({ type: "thinking" });
        }
        return;
      }
      // Usage of each API call, so the token counters move during long agent turns.
      case "message_delta":
        if (ev.usage) this.emit({ type: "usage", usage: ev.usage });
        return;
      case "content_block_delta":
        if (ev.delta?.type === "text_delta") {
          this.emit({ type: "text-delta", key: `${this.messageId}:${ev.index}`, text: ev.delta.text });
        }
        return;
    }
  }
}

export function flattenContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c: any) => (c?.type === "text" ? c.text : c?.type === "image" ? "[imagem]" : ""))
      .join("\n");
  }
  return "";
}
