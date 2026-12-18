/**
 * The only place that knows the shape of `claude -p --output-format stream-json`.
 *
 * The CLI does not publish a schema for it, so everything else in Phoenix A talks to the
 * normalized `SessionEvent`s made here. `StreamParser` is pure (no process, no timers): feed it
 * one parsed JSON line at a time. The contract tests (streamJson.test.ts) pin every message
 * shape we depend on, so a CLI update that renames a field fails a test instead of the chat.
 */
import type { ModelTokens } from "../providers/deepseek.js";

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

/** Plan usage from Claude Code's rate_limit_event (0–1 utilization; resets in epoch seconds). */
export interface PlanLimits {
  session?: number;
  week?: number;
  sessionResets?: number;
  weekResets?: number;
  at: number;
}

/**
 * The plan percentages in Claude Code's /usage report ("Current session: 38% used · …",
 * "Current week (all models): 38% used · …"). The report is read when /usage runs, so it is
 * newer than the last rate_limit_event, which came with the previous request.
 */
export function limitsFromUsageReport(text: string): { session?: number; week?: number } | undefined {
  const session = text.match(/^\s*Current session:\s*(\d{1,3}(?:\.\d+)?)%\s+used\b/im);
  const week = text.match(/^\s*Current week \(all models\):\s*(\d{1,3}(?:\.\d+)?)%\s+used\b/im);
  if (!session && !week) return undefined;
  return {
    ...(session ? { session: Number(session[1]) / 100 } : {}),
    ...(week ? { week: Number(week[1]) / 100 } : {}),
  };
}

/**
 * The shown limits after a /usage report: its percentages, the reset times kept from the last
 * rate_limit_event unless they already passed (a passed reset would zero the new numbers).
 */
export function applyUsageReport(prev: PlanLimits | undefined, r: { session?: number; week?: number }, now = Date.now()): PlanLimits {
  const live = (resets: number | undefined) => (resets && resets * 1000 > now ? resets : undefined);
  return {
    session: r.session ?? prev?.session,
    week: r.week ?? prev?.week,
    sessionResets: r.session !== undefined ? live(prev?.sessionResets) : prev?.sessionResets,
    weekResets: r.week !== undefined ? live(prev?.weekResets) : prev?.weekResets,
    at: now,
  };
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
  | { type: "limits"; limits: PlanLimits }
  /** Percentages read from a /usage report: they update the ones shown, keeping the reset times. */
  | { type: "limits-report"; session?: number; week?: number };

/** What one line produced: events for the UI and, for an unknown control request, a reply to write back. */
export interface Parsed {
  events: SessionEvent[];
  reply?: object;
}

/** Top-level message types this parser understands; anything else is counted in `unknown`. */
export const KNOWN_TYPES = ["system", "stream_event", "assistant", "user", "control_request", "rate_limit_event", "result"] as const;

export class StreamParser {
  private messageId = "";
  /** Claude Code's `modelUsage` adds up over the whole process: the last totals, to get each turn's share. */
  private modelTotals: Record<string, ModelTokens> = {};
  private streamed = new Set<string>();
  /** Message types seen that this parser does not know (CLI drift), with how many times. */
  readonly unknown = new Map<string, number>();

  // The stream-json format is not typed by the CLI, so this reads it defensively.
  parse(msg: any): Parsed {
    if (!msg || typeof msg !== "object") return { events: [] };
    // Messages from subagents carry a parent_tool_use_id; only the main thread is shown.
    if (msg.parent_tool_use_id && msg.type !== "control_request") return { events: [] };

    switch (msg.type) {
      case "system":
        if (msg.subtype === "init") {
          return {
            events: [
              {
                type: "init",
                sessionId: msg.session_id,
                model: msg.model ?? "",
                mcpServers: msg.mcp_servers ?? [],
                slashCommands: msg.slash_commands ?? [],
              },
            ],
          };
        }
        if (msg.subtype === "thinking_tokens") return { events: [{ type: "thinking" }] };
        return { events: [] };

      case "stream_event":
        return { events: this.stream(msg.event) };

      case "assistant":
        return {
          events: [
            {
              type: "assistant",
              messageId: msg.message?.id ?? "",
              content: msg.message?.content ?? [],
              streamed: this.streamed.has(msg.message?.id),
            },
          ],
        };

      case "user": {
        const content = msg.message?.content;
        if (!Array.isArray(content)) return { events: [] };
        const events: SessionEvent[] = [];
        for (const block of content) {
          if (block?.type !== "tool_result") continue;
          events.push({
            type: "tool-result",
            toolUseId: block.tool_use_id,
            text: flattenContent(block.content),
            isError: Boolean(block.is_error),
          });
        }
        return { events };
      }

      case "control_request":
        if (msg.request?.subtype === "can_use_tool") {
          return {
            events: [
              {
                type: "permission",
                requestId: msg.request_id,
                toolName: msg.request.tool_name,
                toolUseId: msg.request.tool_use_id ?? "",
                input: msg.request.input ?? {},
                description: msg.request.description,
              },
            ],
          };
        }
        // Unknown control request: answer so the CLI does not hang.
        return { events: [], reply: { type: "control_response", response: { subtype: "error", request_id: msg.request_id, error: "unsupported" } } };

      case "rate_limit_event": {
        const w = msg.rate_limit_info?.unifiedWindows ?? {};
        return {
          events: [
            {
              type: "limits",
              limits: {
                session: w.five_hour?.utilization,
                week: w.seven_day?.utilization,
                sessionResets: w.five_hour?.resetsAt,
                weekResets: w.seven_day?.resetsAt,
                at: Date.now(),
              },
            },
          ],
        };
      }

      case "result": {
        const totals = (msg.modelUsage ?? {}) as Record<string, ModelTokens & { contextWindow?: number }>;
        const models = Object.values(totals);
        const turnTokens: Record<string, ModelTokens> = {};
        for (const [name, u] of Object.entries(totals)) {
          const prev = this.modelTotals[name] ?? {};
          const d = (k: keyof ModelTokens) => Math.max(0, (u[k] ?? 0) - (prev[k] ?? 0));
          turnTokens[name] = {
            inputTokens: d("inputTokens"),
            outputTokens: d("outputTokens"),
            cacheReadInputTokens: d("cacheReadInputTokens"),
            cacheCreationInputTokens: d("cacheCreationInputTokens"),
          };
        }
        this.modelTotals = totals;
        const report = typeof msg.result === "string" ? limitsFromUsageReport(msg.result) : undefined;
        return {
          events: [
            ...(report ? [{ type: "limits-report" as const, ...report }] : []),
            {
              type: "result",
              sessionId: msg.session_id,
              isError: Boolean(msg.is_error),
              text: typeof msg.result === "string" ? msg.result : undefined,
              usage: msg.usage ?? {},
              contextWindow: models.find((m) => m.contextWindow)?.contextWindow,
              turnTokens,
            },
          ],
        };
      }

      default: {
        const kind = String(msg.type ?? "(no type)");
        this.unknown.set(kind, (this.unknown.get(kind) ?? 0) + 1);
        return { events: [] };
      }
    }
  }

  private stream(ev: any): SessionEvent[] {
    switch (ev?.type) {
      case "message_start": {
        this.messageId = ev.message?.id ?? "";
        const u: Usage = ev.message?.usage ?? {};
        const contextTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        return [{ type: "message-start", contextTokens }];
      }
      case "content_block_start": {
        const block = ev.content_block;
        if (block?.type === "text") {
          this.streamed.add(this.messageId);
          return [{ type: "text-start", key: `${this.messageId}:${ev.index}` }];
        }
        if (block?.type === "tool_use") return [{ type: "tool-start", id: block.id, name: block.name, messageId: this.messageId }];
        if (block?.type === "thinking") return [{ type: "thinking" }];
        return [];
      }
      // Usage of each API call, so the token counters move during long agent turns.
      case "message_delta":
        return ev.usage ? [{ type: "usage", usage: ev.usage }] : [];
      case "content_block_delta":
        return ev.delta?.type === "text_delta" ? [{ type: "text-delta", key: `${this.messageId}:${ev.index}`, text: ev.delta.text }] : [];
    }
    return [];
  }
}

export function flattenContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((c: any) => (c?.type === "text" ? c.text : c?.type === "image" ? "[image]" : ""))
      .join("\n");
  }
  return "";
}
