#!/usr/bin/env bun
// Tickets MCP server (stdio, newline-delimited JSON-RPC): Phoenix A starts it for every
// session so Claude records demands as Obsidian notes instead of free-form memory.
// CTUI_PROJECT names the project the tickets belong to.
import readline from "node:readline";
import { pushTicketNow } from "../lib/sync.js";
import { STATUSES, type Ticket, type TicketStatus, formatDuration, listTickets, openTicket, ticketsDir, updateTicket } from "../lib/tickets.js";

const project = process.env.CTUI_PROJECT ?? "";

const TOOLS = [
  {
    name: "ticket_open",
    description:
      "Opens a demand ticket (status open) when the user asks for a concrete piece of work. " +
      "Once per demand; first check ticket_list for an open one that already covers it.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "short title of the demand" },
        scope: { type: "string", description: "what needs to be done, in one or two sentences" },
      },
      required: ["title", "scope"],
    },
  },
  {
    name: "ticket_status",
    description:
      "Changes a ticket's status: 'done' with the solution in one sentence, 'cancelled' with the reason, " +
      "or 'open' to reopen it.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number", description: "ticket number" },
        status: { type: "string", enum: STATUSES },
        result: { type: "string", description: "solution (done) or reason (cancelled), one sentence" },
      },
      required: ["id", "status"],
    },
  },
  {
    name: "ticket_list",
    description: "Lists the current project's tickets (only open ones by default; 'history' brings done and cancelled ones).",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: [...STATUSES, "history", "all"] } },
    },
  },
];

const line = (t: Ticket) => `#${t.id} [${t.status}] ${t.title}${t.scope ? ` — ${t.scope}` : ""}${t.result ? ` → ${t.result}` : ""}${t.minutes !== undefined ? ` (${formatDuration(t.minutes)})` : ""}`;

/** Local note first, then the database; offline, the next sync uploads it. */
async function call(name: string, args: Record<string, unknown>): Promise<string> {
  switch (name) {
    case "ticket_open": {
      const title = String(args.title ?? "").trim();
      if (!title) throw new Error("title is required");
      const t = openTicket(title, String(args.scope ?? ""), project);
      await pushTicketNow(t).catch(() => {});
      return `ticket #${t.id} opened: ${t.title}`;
    }
    case "ticket_status": {
      const status = String(args.status) as TicketStatus;
      if (!STATUSES.includes(status)) throw new Error(`status must be ${STATUSES.join(", ")}`);
      const result = typeof args.result === "string" ? args.result : undefined;
      const t = updateTicket(Number(args.id), { status, result });
      if (!t) throw new Error(`ticket #${args.id} does not exist`);
      await pushTicketNow(t).catch(() => {});
      return `ticket #${t.id} → ${t.status}${t.minutes !== undefined ? ` in ${formatDuration(t.minutes)}` : ""}`;
    }
    case "ticket_list": {
      const want = String(args.status ?? "open");
      const list = listTickets(project).filter((t) => (want === "all" ? true : want === "history" ? t.status !== "open" : t.status === want));
      return list.length ? list.map(line).join("\n") : `no ${want === "all" ? "" : want + " "}tickets in ${project || ticketsDir()}`;
    }
  }
  throw new Error(`unknown tool: ${name}`);
}

const send = (msg: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");

readline.createInterface({ input: process.stdin }).on("line", async (raw) => {
  let msg: { id?: number | string; method?: string; params?: any };
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications need no answer
  switch (method) {
    case "initialize":
      return send({
        id,
        result: {
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "tickets", version: "0.1.0" },
        },
      });
    case "ping":
      return send({ id, result: {} });
    case "tools/list":
      return send({ id, result: { tools: TOOLS } });
    case "tools/call":
      try {
        return send({ id, result: { content: [{ type: "text", text: await call(params?.name, params?.arguments ?? {}) }] } });
      } catch (err) {
        return send({ id, result: { content: [{ type: "text", text: (err as Error).message }], isError: true } });
      }
    default:
      return send({ id, error: { code: -32601, message: `method not supported: ${method}` } });
  }
});
