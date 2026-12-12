import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type { PermissionDecision, PlanLimits, SessionEvent, UserContent } from "../claude/session.js";

/** `grok`, `grok:<model>` or a model name such as `grok-4.7` selects this backend. */
export function isGrokModel(model: string | undefined): boolean {
  return !!model && (model === "grok" || model.startsWith("grok:") || model.startsWith("grok-"));
}

/** Tab session ids of Grok conversations carry this prefix, so Claude never tries to resume one. */
export const GROK_SESSION_PREFIX = "grok:";

export interface GrokOptions {
  cwd: string;
  model?: string;
  /** The tab's session id; resumed only when it is a Grok one. */
  resume?: string;
}

/** The plan's weekly usage, from `grok usage --json`; undefined when Grok cannot tell. */
export function grokUsage(): Promise<PlanLimits | undefined> {
  return new Promise((resolve) => {
    const proc = spawn("grok", ["usage", "--json"], { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    proc.stdout.on("data", (c: Buffer) => (out += c.toString()));
    const timer = setTimeout(() => proc.kill(), 30_000);
    proc.on("error", () => resolve(undefined));
    proc.on("exit", () => {
      clearTimeout(timer);
      try {
        const u = JSON.parse(out);
        if (u.status !== "ok" || typeof u.usedPercent !== "number") return resolve(undefined);
        const resets = Date.parse(u.resetsAt);
        resolve({ week: u.usedPercent / 100, weekResets: Number.isNaN(resets) ? undefined : resets / 1000, at: Date.now(), source: "grok" });
      } catch {
        resolve(undefined);
      }
    });
  });
}

const LOGIN_HINT = "Grok sem login: rode `grok login --device-auth` num terminal.";

/** Grok tool names and inputs in Claude Code's shape, so diffs, undo and "always allow" work unchanged. */
function asClaudeTool(name: string, input: Record<string, unknown>): { name: string; input: Record<string, unknown> } {
  switch (name) {
    case "write":
      return { name: "Write", input: { file_path: input.file_path, content: input.content } };
    case "search_replace":
      return {
        name: "Edit",
        input: { file_path: input.file_path, old_string: input.old_string, new_string: input.new_string, replace_all: input.replace_all },
      };
    case "read_file":
      return { name: "Read", input: { file_path: input.target_file } };
    case "run_terminal_command":
      return { name: "Bash", input: { command: input.command, description: input.description } };
    default:
      return { name, input };
  }
}

function toolName(update: any): string {
  return update._meta?.["x.ai/tool"]?.name ?? update.title ?? "tool";
}

function toolText(update: any): string {
  const parts = (update.content ?? [])
    .map((c: any) => (c?.type === "content" && c.content?.type === "text" ? c.content.text : ""))
    .filter(Boolean);
  return parts.length ? parts.join("\n") : String(update.rawOutput?.output_for_prompt ?? "");
}

/**
 * Grok Build as an ACP agent (`grok agent stdio`, JSON-RPC on stdin/stdout). One process per tab:
 * it asks before editing or running commands, and those requests become the app's permission prompts.
 * Reading .env is blocked by a deny rule in ~/.grok/config.toml (rules passed as flags are ignored here).
 */
export class GrokSession {
  private proc?: ChildProcessWithoutNullStreams;
  private listeners = new Set<(e: SessionEvent) => void>();
  private nextId = 0;
  private calls = new Map<number, (msg: any) => void>();
  private ready?: Promise<string>;
  private sessionId = "";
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

  constructor(readonly options: GrokOptions) {}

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
        if (msg.error) return this.result(true, msg.error.message ?? "erro do Grok");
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
    if (edited) this.note("⚠ O Grok não aceita a ação editada antes de aplicar; ela foi recusada. Peça a mudança por mensagem.");
  }

  interrupt(): void {
    if (this.sessionId) this.write({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.sessionId } });
  }

  stop(): void {
    const proc = this.proc;
    this.proc = undefined;
    proc?.stdin.end();
    proc?.kill("SIGTERM");
  }

  private start(): void {
    const { cwd, model } = this.options;
    const args = ["agent"];
    if (model && model !== "grok") args.push("-m", model.replace(/^grok:/, ""));
    args.push("stdio");
    const proc = spawn("grok", args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: process.env });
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
      this.emit({ type: "exit", code: null, error: `não foi possível iniciar o grok: ${err.message}` });
    });
    proc.on("exit", (code) => {
      const wasCurrent = this.proc === proc;
      if (wasCurrent) this.proc = undefined;
      for (const done of this.calls.values()) done({ error: { message: "o grok encerrou" } });
      this.calls.clear();
      if (wasCurrent || code !== 0) this.emit({ type: "exit", code, error: code ? this.stderr.trim() || undefined : undefined });
    });
    this.ready = this.open();
    this.ready.catch(() => {});
  }

  /** initialize → authenticate → resume the tab's Grok session, or a new one. */
  private async open(): Promise<string> {
    const init = await this.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    if (init.error) throw new Error(init.error.message ?? "o grok não iniciou");
    const auth = await this.call("authenticate", { methodId: "cached_token" });
    if (auth.error) throw new Error(LOGIN_HINT);
    const { cwd, resume } = this.options;
    let sessionId = "";
    if (resume?.startsWith(GROK_SESSION_PREFIX)) {
      const id = resume.slice(GROK_SESSION_PREFIX.length);
      const r = await this.call("session/resume", { sessionId: id, cwd, mcpServers: [] });
      if (!r.error) sessionId = id;
    }
    if (!sessionId) {
      const r = await this.call("session/new", { cwd, mcpServers: [] });
      if (r.error) throw new Error(r.error.message ?? "o grok não abriu a sessão");
      sessionId = r.result.sessionId;
    }
    this.sessionId = sessionId;
    this.emit({ type: "init", sessionId: GROK_SESSION_PREFIX + sessionId, model: "grok", mcpServers: [], slashCommands: [] });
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

  private result(isError: boolean, text?: string): void {
    grokUsage().then((limits) => limits && this.emit({ type: "limits", limits }));
    this.emit({ type: "result", sessionId: this.sessionId ? GROK_SESSION_PREFIX + this.sessionId : "", isError, text, usage: {}, contextWindow: this.contextWindow });
  }

  /** A line of text from the app itself, shown in the answer. */
  private note(text: string): void {
    this.part++;
    const key = `grok:${this.turn}:${this.part}:nota`;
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
    if (msg.method === "_x.ai/models/update") {
      const current = (msg.params?.availableModels ?? []).find((m: any) => m.modelId === msg.params?.currentModelId);
      this.contextWindow = current?._meta?.totalContextTokens ?? this.contextWindow;
      return;
    }
    if (msg.method === "_x.ai/session_notification" && msg.params?.update?.sessionUpdate === "turn_completed") {
      const u = msg.params.update.usage ?? {};
      const cached = u.cachedReadTokens ?? 0;
      this.emit({ type: "usage", usage: { input_tokens: Math.max(0, (u.inputTokens ?? 0) - cached), cache_read_input_tokens: cached, output_tokens: u.outputTokens ?? 0 } });
      return;
    }
    // Any other request must be answered, or the agent waits for it.
    if ("id" in msg) this.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "não suportado" } });
  }

  private update(u: any): void {
    switch (u.sessionUpdate) {
      case "agent_thought_chunk":
        if (!this.thinking) this.emit({ type: "thinking" });
        this.thinking = true;
        return;
      case "agent_message_chunk": {
        const text = u.content?.type === "text" ? u.content.text : "";
        if (!text) return;
        const key = `grok:${this.turn}:${this.part}`;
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
        if (!this.shown.has(id) && u.rawInput && Object.keys(u.rawInput).length) this.showTool(id, toolName(u), u.rawInput);
        if (u.status === "completed" || u.status === "failed") {
          this.emit({ type: "tool-result", toolUseId: id, text: toolText(u), isError: u.status === "failed" });
        }
        return;
      }
    }
  }

  private showTool(id: string, name: string, rawInput: Record<string, unknown>): void {
    this.shown.add(id);
    const { variant: _variant, ...input } = rawInput;
    const tool = asClaudeTool(name, input);
    this.inputs.set(id, tool.input);
    this.textOpen = false;
    this.part++;
    this.emit({ type: "tool-start", id, name: tool.name });
    this.emit({ type: "assistant", messageId: `grok:${this.turn}`, content: [{ type: "tool_use", id, name: tool.name, input: tool.input }], streamed: true });
  }

  private permission(rpcId: number, params: any): void {
    const call = params.toolCall ?? {};
    const id: string = call.toolCallId ?? "";
    const name = toolName(call);
    if (!this.shown.has(id) && call.rawInput) this.showTool(id, name, call.rawInput);
    const requestId = `grok-perm-${rpcId}-${id}`;
    this.permissions.set(requestId, { rpcId, options: params.options ?? [], toolUseId: id });
    const { variant: _variant, ...input } = call.rawInput ?? {};
    const tool = asClaudeTool(name, input);
    // The prompt shows this input; an approval with anything else means the user edited it.
    this.inputs.set(id, tool.input);
    this.emit({ type: "permission", requestId, toolName: tool.name, toolUseId: id, input: tool.input, description: call.title });
  }
}
