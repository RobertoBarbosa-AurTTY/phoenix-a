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
    name: "ticket_abrir",
    description:
      "Abre um ticket de demanda (status pendente) quando o usuário pede um trabalho concreto. " +
      "Uma vez por demanda; antes, veja em ticket_listar se já existe um pendente para ela.",
    inputSchema: {
      type: "object",
      properties: {
        titulo: { type: "string", description: "título curto da demanda" },
        escopo: { type: "string", description: "o que precisa ser feito, em uma ou duas frases" },
      },
      required: ["titulo", "escopo"],
    },
  },
  {
    name: "ticket_status",
    description:
      "Muda o status de um ticket: 'finalizado' com a solução em uma frase, 'cancelado' com o motivo, " +
      "ou 'pendente' para reabrir.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number", description: "número do ticket" },
        status: { type: "string", enum: STATUSES },
        resultado: { type: "string", description: "solução (finalizado) ou motivo (cancelado), uma frase" },
      },
      required: ["id", "status"],
    },
  },
  {
    name: "ticket_listar",
    description: "Lista os tickets do projeto atual (por padrão só os pendentes; 'historico' traz finalizados e cancelados).",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: [...STATUSES, "historico", "todos"] } },
    },
  },
];

const line = (t: Ticket) => `#${t.id} [${t.status}] ${t.title}${t.scope ? ` — ${t.scope}` : ""}${t.result ? ` → ${t.result}` : ""}${t.minutes !== undefined ? ` (${formatDuration(t.minutes)})` : ""}`;

/** Local note first, then the database; offline, the next sync uploads it. */
async function call(name: string, args: Record<string, unknown>): Promise<string> {
  switch (name) {
    case "ticket_abrir": {
      const title = String(args.titulo ?? "").trim();
      if (!title) throw new Error("titulo é obrigatório");
      const t = openTicket(title, String(args.escopo ?? ""), project);
      await pushTicketNow(t).catch(() => {});
      return `ticket #${t.id} aberto: ${t.title}`;
    }
    case "ticket_status": {
      const status = String(args.status) as TicketStatus;
      if (!STATUSES.includes(status)) throw new Error(`status deve ser ${STATUSES.join(", ")}`);
      const result = typeof args.resultado === "string" ? args.resultado : undefined;
      const t = updateTicket(Number(args.id), { status, result });
      if (!t) throw new Error(`ticket #${args.id} não existe`);
      await pushTicketNow(t).catch(() => {});
      return `ticket #${t.id} → ${t.status}${t.minutes !== undefined ? ` em ${formatDuration(t.minutes)}` : ""}`;
    }
    case "ticket_listar": {
      const want = String(args.status ?? "pendente");
      const list = listTickets(project).filter((t) => (want === "todos" ? true : want === "historico" ? t.status !== "pendente" : t.status === want));
      return list.length ? list.map(line).join("\n") : `nenhum ticket ${want === "todos" ? "" : want + " "}em ${project || ticketsDir()}`;
    }
  }
  throw new Error(`ferramenta desconhecida: ${name}`);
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
      return send({ id, error: { code: -32601, message: `método não suportado: ${method}` } });
  }
});
