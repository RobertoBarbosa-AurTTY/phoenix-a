import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type { PermissionDecision, PlanLimits, SessionEvent, UserContent } from "../claude/session.js";
import type { Agent } from "../state/types.js";

/** A tool call in Claude Code's shape, so diffs, undo and "always allow" work unchanged. */
export interface MappedTool {
  name: string;
  input: Record<string, unknown>;
}

export interface AcpOptions {
  cwd: string;
  model?: string;
  resume?: string;
  /** Phoenix's effort setting (low | medium | high), for agents that take one. */
  effort?: string;
}

/** What differs between ACP agents: how to start one, sign in, and read its tool calls. */
export interface AcpProvider {
  agent: Agent;
  /** Name shown to the user, e.g. "Grok". */
  label: string;
  /** Tab session ids of this agent's conversations carry it, so no other backend tries to resume one. */
  prefix: string;
  /** Folder where the agent keeps a conversation's files (generated images…), if it has one. */
  sessionDir?(cwd: string, sessionId: string): string;
  command(model?: string, effort?: string): { cmd: string; args: string[] };
  /** ACP `authenticate` method to call after initialize; none when the agent signs in by itself. */
  authMethod?: string;
  loginHint: string;
  /**
   * The tool behind an ACP tool_call (or a permission request's toolCall), mapped to Claude Code's
   * names. Undefined when the call carries nothing to show yet; a later update or the permission
   * request will.
   */
  tool(update: any): MappedTool | undefined;
  /** Plan usage for the status bar, when the agent can tell. */
  usage?(): Promise<PlanLimits | undefined>;
  /** The turn's tokens come in the session/prompt result (Grok sends them in its own notification). */
  resultUsage?: boolean;
}

/** What the agent printed on stderr, without update notices ("A new version of … is available"). */
function cleanStderr(stderr: string): string | undefined {
  const lines = stderr.split("\n").filter((l) => !/new version of .* is available/i.test(l));
  return lines.join("\n").trim() || undefined;
}

/** Text a finished tool call returned. */
function toolText(update: any): string {
  const parts = (update.content ?? [])
    .map((c: any) => (c?.type === "content" && c.content?.type === "text" ? c.content.text : ""))
    .filter(Boolean);
  if (parts.length) return parts.join("\n");
  const raw = update.rawOutput;
  return String(raw?.output_for_prompt ?? raw?.content ?? "");
}

/**
 * An agent spoken to over ACP (JSON-RPC on stdin/stdout), one process per tab. It asks before
 * editing or running commands, and those requests become the app's permission prompts.
 */
export class AcpSession {
  private proc?: ChildProcessWithoutNullStreams;
  private listeners = new Set<(e: SessionEvent) => void>();
  private nextId = 0;
  private calls = new Map<number, (msg: any) => void>();
  private ready?: Promise<string>;
  private sessionId = "";
  /** Processes we ended ourselves (model or setting changed): their exit is not an error. */
  private stopped = new WeakSet<ChildProcessWithoutNullStreams>();
  private stderr = "";
  private turn = 0;
  private part = 0;
  private textOpen = false;
  private thinking = false;
  private contextWindow?: number;
  /** Tool calls already shown, so later updates do not repeat them. */
  private shown = new Set<string>();
  /** Inputs shown per tool call, to notice a permission edited before approval. */
  private inputs = new Map<string, Record<string, unknown>>();
  private permissions = new Map<string, { rpcId: number; options: { optionId: string; kind: string }[]; toolUseId: string }>();

  constructor(
    readonly provider: AcpProvider,
    readonly options: AcpOptions,
  ) {}

  get running(): boolean {
    return this.proc !== undefined;
  }

  subscribe(listener: (e: SessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(content: UserContent): void {
    if (!this.proc) this.start();
    const prompt = typeof content === "string"
      ? [{ type: "text", text: content }]
      : content.map((c) => (c.type === "text" ? { type: "text", text: c.text } : { type: "image", data: c.source.data, mimeType: c.source.media_type }));
    this.turn++;
    this.part = 0;
    this.textOpen = false;
    this.thinking = false;
    this.ready!
      .then((sessionId) => this.call("session/prompt", { sessionId, prompt }))
      .then((msg) => {
        if (msg.error) return this.result(true, rpcErrorText(msg.error) ?? `erro do ${this.provider.label}`);
        const u = msg.result?.usage;
        if (u && this.provider.resultUsage) this.usage(u);
        this.result(false);
      })
      .catch((err: Error) => this.result(true, err.message));
  }

  respond(requestId: string, decision: PermissionDecision): void {
    const p = this.permissions.get(requestId);
    if (!p) return;
    this.permissions.delete(requestId);
    const edited = decision.behavior === "allow" && JSON.stringify(decision.updatedInput) !== JSON.stringify(this.inputs.get(p.toolUseId));
    const allow = decision.behavior === "allow" && !edited;
    const option = p.options.find((o) => o.kind === (allow ? "allow_once" : "reject_once")) ?? p.options.find((o) => o.kind.startsWith(allow ? "allow" : "reject"));
    this.write({ jsonrpc: "2.0", id: p.rpcId, result: option ? { outcome: { outcome: "selected", optionId: option.optionId } } : { outcome: { outcome: "cancelled" } } });
    if (edited) this.note(`⚠ O ${this.provider.label} não aceita a ação editada antes de aplicar; ela foi recusada. Peça a mudança por mensagem.`);
  }

  interrupt(): void {
    if (this.sessionId) this.write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.sessionId } });
  }

  stop(): void {
    const proc = this.proc;
    this.proc = undefined;
    if (proc) this.stopped.add(proc);
    proc?.stdin.end();
    proc?.kill("SIGTERM");
  }

  private start(): void {
    const { cwd, model, effort } = this.options;
    const name = this.provider.label.toLowerCase();
    const { cmd, args } = this.provider.command(model, effort);
    const proc = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env });
    this.proc = proc;
    this.stderr = "";
    readline.createInterface({ input: proc.stdout }).on("line", (line) => {
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        return; // Ignore non-JSON noise on stdout.
      }
      this.handle(msg);
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-4000);
    });
    proc.stdin.on("error", () => {});
    proc.on("error", (err) => {
      if (this.proc === proc) this.proc = undefined;
      this.emit({ type: "exit", code: null, error: `não foi possível iniciar o ${name}: ${err.message}` });
    });
    proc.on("exit", (code) => {
      const wasCurrent = this.proc === proc;
      if (wasCurrent) this.proc = undefined;
      for (const done of this.calls.values()) done({ error: { message: `o ${name} encerrou` } });
      this.calls.clear();
      if (this.stopped.has(proc)) return;
      if (wasCurrent || code !== 0) this.emit({ type: "exit", code, error: code ? cleanStderr(this.stderr) : undefined });
    });
    this.ready = this.open();
    this.ready.catch(() => {});
  }

  /** initialize → authenticate → resume the tab's session, or a new one. */
  private async open(): Promise<string> {
    const name = this.provider.label.toLowerCase();
    const init = await this.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    if (init.error) throw new Error(init.error.message ?? `o ${name} não iniciou`);
    if (this.provider.authMethod) {
      const auth = await this.call("authenticate", { methodId: this.provider.authMethod });
      if (auth.error) throw new Error(this.provider.loginHint);
    }
    const { cwd, resume } = this.options;
    const prefix = this.provider.prefix;
    let sessionId = "";
    if (resume?.startsWith(prefix)) {
      const id = resume.slice(prefix.length);
      const r = await this.call("session/resume", { sessionId: id, cwd, mcpServers: [] });
      if (!r.error) sessionId = id;
    }
    if (!sessionId) {
      const r = await this.call("session/new", { cwd, mcpServers: [] });
      if (r.error) throw new Error(/auth|login|sign/i.test(r.error.message ?? "") ? this.provider.loginHint : r.error.message ?? `o ${name} não abriu a sessão`);
      sessionId = r.result.sessionId;
    }
    this.sessionId = sessionId;
    this.emit({ type: "init", sessionId: prefix + sessionId, model: name, mcpServers: [], slashCommands: [] });
    return sessionId;
  }

  private call(method: string, params: unknown): Promise<any> {
    const id = ++this.nextId;
    return new Promise((resolve) => {
      this.calls.set(id, resolve);
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private write(message: object): void {
    this.proc?.stdin.write(JSON.stringify(message) + "\n");
  }

  private emit(event: SessionEvent): void {
    for (const l of this.listeners) l(event);
  }

  private usage(u: any): void {
    const cached = u.cachedReadTokens ?? 0;
    this.emit({ type: "usage", usage: { input_tokens: Math.max(0, (u.inputTokens ?? 0) - cached), cache_read_input_tokens: cached, output_tokens: u.outputTokens ?? 0 } });
  }

  private result(isError: boolean, text?: string): void {
    this.provider.usage?.().then((limits) => limits && this.emit({ type: "limits", limits }));
    const sessionId = this.sessionId ? this.provider.prefix + this.sessionId : "";
    this.emit({ type: "result", sessionId, isError, text, usage: {}, contextWindow: this.contextWindow });
  }

  /** A line of text from the app itself, shown in the answer. */
  private note(text: string): void {
    this.part++;
    const key = `${this.provider.agent}:${this.turn}:${this.part}:nota`;
    this.emit({ type: "text-start", key });
    this.emit({ type: "text-delta", key, text });
    this.textOpen = false;
  }

  // ACP is JSON-RPC: responses to our calls, requests from the agent (with an id) and notifications.
  private handle(msg: any): void {
    if (!msg.method) {
      this.calls.get(msg.id)?.(msg);
      this.calls.delete(msg.id);
      return;
    }
    if (msg.method === "session/update") return this.update(msg.params?.update ?? {});
    if (msg.method === "session/request_permission") return this.permission(msg.id, msg.params ?? {});
    // Grok's own extensions: its model list (with the context size) and per-turn usage.
    if (msg.method === "_x.ai/models/update") {
      const current = (msg.params?.availableModels ?? []).find((m: any) => m.modelId === msg.params?.currentModelId);
      this.contextWindow = current?._meta?.totalContextTokens ?? this.contextWindow;
      return;
    }
    if (msg.method === "_x.ai/session_notification" && msg.params?.update?.sessionUpdate === "turn_completed") {
      this.usage(msg.params.update.usage ?? {});
      return;
    }
    // Any other request must be answered, or the agent waits for it.
    if ("id" in msg) this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "não suportado" } });
  }

  private update(u: any): void {
    switch (u.sessionUpdate) {
      case "usage_update":
        if (typeof u.size === "number") this.contextWindow = u.size;
        // The real context size lets the session roll (lib/roll.ts) on facts, not on an estimate.
        if (typeof u.used === "number") this.emit({ type: "context", tokens: u.used });
        return;
      case "agent_thought_chunk":
        if (!this.thinking) this.emit({ type: "thinking" });
        this.thinking = true;
        return;
      case "agent_message_chunk": {
        const text = u.content?.type === "text" ? u.content.text : "";
        if (!text) return;
        const key = `${this.provider.agent}:${this.turn}:${this.part}`;
        if (!this.textOpen) this.emit({ type: "text-start", key });
        this.textOpen = true;
        this.thinking = false;
        this.emit({ type: "text-delta", key, text });
        return;
      }
      case "tool_call":
      case "tool_call_update": {
        const id: string = u.toolCallId;
        if (!id) return;
        if (!this.shown.has(id)) {
          const tool = this.provider.tool(u);
          if (tool) this.showTool(id, tool);
        }
        if (u.status === "completed" || u.status === "failed") {
          this.emit({ type: "tool-result", toolUseId: id, text: toolText(u), isError: u.status === "failed" });
        }
        return;
      }
    }
  }

  private showTool(id: string, tool: MappedTool): void {
    this.shown.add(id);
    this.inputs.set(id, tool.input);
    this.textOpen = false;
    this.part++;
    this.emit({ type: "tool-start", id, name: tool.name });
    this.emit({ type: "assistant", messageId: `${this.provider.agent}:${this.turn}`, content: [{ type: "tool_use", id, name: tool.name, input: tool.input }], streamed: true });
  }

  private permission(rpcId: number, params: any): void {
    const call = params.toolCall ?? {};
    const id: string = call.toolCallId ?? "";
    const tool = this.provider.tool(call) ?? { name: call.title ?? "tool", input: {} };
    if (!this.shown.has(id)) this.showTool(id, tool);
    const requestId = `${this.provider.agent}-perm-${rpcId}-${id}`;
    this.permissions.set(requestId, { rpcId, options: params.options ?? [], toolUseId: id });
    // The prompt shows this input; an approval with anything else means the user edited it.
    this.inputs.set(id, tool.input);
    this.emit({ type: "permission", requestId, toolName: tool.name, toolUseId: id, input: tool.input, description: call.title });
  }
}

/** JSON-RPC errors often say only "Internal error"; the real cause (e.g. HTTP 402, no balance) is in `data.message`. */
function rpcErrorText(error: { message?: string; data?: { message?: string } }): string | undefined {
  const detail = error.data?.message?.replace(/^API error \(status (\d+)[^)]*\):\s*/, "HTTP $1: ");
  return detail || error.message;
}
