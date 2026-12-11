// MCP "triagem": terceiriza a leitura de log para modelos grátis da NVIDIA, para o Claude só investigar o que é novo.
// - consultar_problemas: busca por significado nas notas Problemas/ do Obsidian (nvidia/nemotron-3.5-embed-8b).
// - triar_log: agrupa os erros por assinatura (local), classifica (nvidia/nemotron-3.5-bolt-e4b) e consulta as notas.
// Se a NVIDIA falhar (ou com local:true), a classificação cai para o ollama local (qwen3:4b-instruct, cabe inteiro na GPU).
// Tudo que sai da máquina passa antes pelo redact() do claude-tui e pelas regras extras abaixo.
// Uso: deno run --node-modules-dir=none --allow-net=integrate.api.nvidia.com,localhost:11434 --allow-read --allow-write=~/.cache/triagem --allow-env mcp/triagem.ts
import { McpServer } from "npm:@modelcontextprotocol/sdk@1.17.4/server/mcp.js";
import { StdioServerTransport } from "npm:@modelcontextprotocol/sdk@1.17.4/server/stdio.js";
import { z } from "npm:zod@3.25.76";
import { join } from "jsr:@std/path@1.1.2";
import { redact } from "../src/lib/redact.ts";

const HOME = Deno.env.get("HOME")!;
const NOTAS = Deno.env.get("TRIAGEM_NOTAS") ?? join(HOME, "Obsidian Vault/Claude/Problemas");
const CACHE = join(HOME, ".cache/triagem");
const INDICE = join(CACHE, "indice.json");
const USO = join(CACHE, "uso.jsonl"); // uma linha por triagem; o claude-tui soma o dia na barra de status
const DUMP = Deno.env.get("TRIAGEM_DUMP"); // se definido, grava aqui tudo que foi enviado à NVIDIA (auditoria)
const API = "https://integrate.api.nvidia.com/v1";
const EMBED = Deno.env.get("TRIAGEM_EMBED") ?? "nvidia/nemotron-3.5-embed-8b";
const CHAT = Deno.env.get("TRIAGEM_MODELO") ?? "nvidia/nemotron-3.5-bolt-e4b";
const LOCAL = Deno.env.get("TRIAGEM_LOCAL_URL") ?? "http://localhost:11434/v1"; // ollama, formato OpenAI
const LOCAL_MODELO = Deno.env.get("TRIAGEM_LOCAL_MODELO") ?? "qwen3:4b-instruct";
const CORTE = 0.5; // similaridade a partir da qual a nota provavelmente trata do mesmo erro

function chave(): string {
  const env = Deno.env.get("NVIDIA_API_KEY");
  if (env) return env;
  const t = Deno.readTextFileSync(join(HOME, ".config/triagem/env"));
  const m = t.match(/^NVIDIA_API_KEY=(.+)$/m);
  if (!m) throw new Error("NVIDIA_API_KEY ausente em ~/.config/triagem/env");
  return m[1]!.trim();
}

// O redact() cobre segredos e dados pessoais; estas regras cobrem o que é interno da empresa.
const EXTRAS: [RegExp, string][] = [
  [/\bnvapi-[\w-]{20,}/g, "‹CHAVE›"],
  [/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, "‹IP›"],
  [/\b(\w*(?:password|passwd|secret|senha|token|api_?key)\w*\s*[:=]\s*)["']?[^\s"',;‹]{3,}["']?/gi, "$1‹SEGREDO›"], // ORACLE_PASSWORD=…
  [/\b(?:\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})\b/g, "‹DOC›"], // CPF/CNPJ sem máscara
  [/\b\d{44}\b/g, "‹CHAVE_NFE›"],
  [/(\/home\/|\/mnt\/c\/Users\/)[^/\s]+/g, "$1‹USUARIO›"],
];

// Termos locais (nomes de pessoas, domínios e sistemas da empresa), um por linha; fora do repo, que é público.
// Cada linha é uma regex sem diferenciar maiúsculas; o termo vira ‹INTERNO›. Linhas com # são comentário.
const LOCAIS: RegExp[] = (() => {
  try {
    return Deno.readTextFileSync(join(HOME, ".config/triagem/mascarar.txt")).split("\n").map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#")).map((l) => new RegExp(`[\\w.*-]*(?:${l})[\\w.-]*`, "gi"));
  } catch {
    return [];
  }
})();

function mascarar(texto: string, projeto?: string): string {
  let out = redact(texto, projeto ?? NOTAS).text;
  for (const [re, to] of EXTRAS) out = out.replace(re, to);
  for (const re of LOCAIS) out = out.replace(re, "‹INTERNO›");
  return out;
}

async function nvidia(rota: string, corpo: unknown): Promise<any> {
  if (DUMP) await Deno.writeTextFile(DUMP, JSON.stringify({ rota, corpo }) + "\n", { append: true });
  for (let tentativa = 1; ; tentativa++) {
    const r = await fetch(`${API}/${rota}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${chave()}`, "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(60_000),
    });
    if (r.ok) return await r.json();
    const erro = `${r.status} ${(await r.text()).slice(0, 200)}`;
    if (tentativa >= 3 || ![429, 500, 502, 503, 504].includes(r.status)) throw new Error(`NVIDIA ${rota}: ${erro}`);
    await new Promise((ok) => setTimeout(ok, 1000 * tentativa));
  }
}

async function vetores(textos: string[], tipo: "query" | "passage"): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < textos.length; i += 16) {
    const d = await nvidia("embeddings", { model: EMBED, input: textos.slice(i, i + 16), input_type: tipo, encoding_format: "float" });
    out.push(...d.data.map((x: { embedding: number[] }) => x.embedding));
  }
  return out;
}

const cos = (a: number[], b: number[]) => {
  let p = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) (p += a[i]! * b[i]!), (na += a[i]! ** 2), (nb += b[i]! ** 2);
  return p / Math.sqrt(na * nb);
};

// ---------- índice das notas ----------

type Nota = { mtime: number; vetor: number[] };
type Indice = Record<string, Nota>;

/** O trecho da nota que identifica o problema: título, erros, palavras, sintoma e causa. */
function resumoNota(nome: string, md: string): string {
  const campo = (k: string) => md.match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1] ?? "";
  const corpo = md.replace(/^---[\s\S]*?\n---\n/, "").split(/\n## /)[0]!;
  return [nome.replace(/\.md$/, ""), campo("erros"), campo("palavras"), corpo].join("\n").slice(0, 3000);
}

async function indice(): Promise<Indice> {
  const atual: Indice = JSON.parse(await Deno.readTextFile(INDICE).catch(() => "{}"));
  const novos: { nome: string; mtime: number; texto: string }[] = [];
  const vistos = new Set<string>();
  for await (const e of Deno.readDir(NOTAS)) {
    if (!e.isFile || !e.name.endsWith(".md")) continue;
    vistos.add(e.name);
    const mtime = (await Deno.stat(join(NOTAS, e.name))).mtime?.getTime() ?? 0;
    if (atual[e.name]?.mtime === mtime) continue;
    novos.push({ nome: e.name, mtime, texto: mascarar(resumoNota(e.name, await Deno.readTextFile(join(NOTAS, e.name)))) });
  }
  let mudou = Object.keys(atual).some((n) => !vistos.has(n));
  for (const n of Object.keys(atual)) if (!vistos.has(n)) delete atual[n];
  if (novos.length) {
    const vs = await vetores(novos.map((n) => n.texto), "passage");
    novos.forEach((n, i) => (atual[n.nome] = { mtime: n.mtime, vetor: vs[i]! }));
    mudou = true;
  }
  if (mudou) {
    await Deno.mkdir(CACHE, { recursive: true });
    await Deno.writeTextFile(INDICE, JSON.stringify(atual));
  }
  return atual;
}

/** Causa e solução da nota, lidas do disco (não saem da máquina). */
async function solucao(nome: string): Promise<string> {
  const md = await Deno.readTextFile(join(NOTAS, nome));
  const status = md.match(/^status:\s*(.*)$/m)?.[1] ?? "?";
  const pega = (k: string) => md.match(new RegExp(`\\*\\*${k}[^*]*:\\*\\*\\s*([\\s\\S]*?)(?=\\n\\*\\*|\\n## |$)`))?.[1]?.trim();
  const partes = [pega("Causa"), pega("Solução") ?? pega("Decisão")].filter(Boolean);
  return `status: ${status}\n${partes.join("\n").slice(0, 1200)}`;
}

async function consultar(erros: string[], limite: number) {
  const idx = await indice();
  const nomes = Object.keys(idx);
  const qs = await vetores(erros.map((e) => mascarar(e).slice(0, 3000)), "query");
  return qs.map((q) =>
    nomes.map((n) => ({ nota: n.replace(/\.md$/, ""), arquivo: n, score: cos(q, idx[n]!.vetor) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limite)
  );
}

// ---------- agrupamento local do log ----------

const ERRO = /\b(\w*error|erro|\w*exception|uncaught|fatal|fail(ed|ure)?|panic|traceback|ORA-\d+|ER_[A-Z_]+|status(Code)?[ =:]+[45]\d\d|\b[45]\d\d (Bad|Unprocessable|Internal|Not Found|Unauthorized|Forbidden))\b/i;
const CONTINUA = /^\s+(at |\.\.\.|[\w$.]+@|File "|\^|~)|^\s{2,}\S|^Caused by|^\s*}\s*$/;

type Grupo = { assinatura: string; vezes: number; exemplo: string; origem?: string };

function agrupar(log: string): Grupo[] {
  const blocos: string[] = [];
  for (const linha of log.split("\n")) {
    if (blocos.length && CONTINUA.test(linha)) blocos[blocos.length - 1] += "\n" + linha;
    else blocos.push(linha);
  }
  const grupos = new Map<string, Grupo>();
  for (const b of blocos) {
    if (!ERRO.test(b)) continue;
    const primeira = b.split("\n")[0]!
      .replace(/^\S*\d{4}-\d\d-\d\d[T ][\d:.,]+Z?\S*\s*/, "") // timestamp
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, "‹uuid›")
      .replace(/\b[0-9a-f]{12,}\b/gi, "‹hex›")
      .replace(/(["'])[^"']{20,}\1/g, "$1…$1")
      .replace(/\d+/g, "N")
      .trim();
    const origem = b.match(/(?:file:\/\/)?\/?(?:app\/)?(src\/[\w./-]+\.\w+:\d+)/)?.[1];
    const assinatura = `${primeira.slice(0, 200)}${origem ? " @ " + origem : ""}`;
    const g = grupos.get(assinatura);
    if (g) g.vezes++;
    else grupos.set(assinatura, { assinatura, vezes: 1, exemplo: b.split("\n").slice(0, 8).join("\n").slice(0, 1500), origem });
  }
  return [...grupos.values()].sort((a, b) => b.vezes - a.vezes);
}

type Rotulos = Record<number, { gravidade: string; ruido: boolean; resumo: string }>;

async function classificar(grupos: Grupo[], soLocal: boolean): Promise<{ rotulos: Rotulos; via: string }> {
  const lista = grupos.map((g, i) => `#${i + 1} (${g.vezes}x)\n${g.exemplo}`).join("\n\n");
  const prompt =
    "Você faz triagem de logs de backend. Para cada erro numerado, responda SÓ um JSON array: " +
    '[{"id":1,"gravidade":"critico|alto|medio|baixo","ruido":false,"resumo":"até 12 palavras em português"}]. ' +
    "ruido=true SÓ para o que não exige ação: timeout do lado do cliente, 404 de rota inexistente, health check. " +
    "Erro devolvido por API externa que chamamos (4xx/5xx de marketplace, banco, SEFAZ) NÃO é ruído.\n\n" + lista;
  const corpo = { temperature: 0, max_tokens: 2000, messages: [{ role: "user", content: prompt }] };
  let d, via;
  try {
    if (soLocal) throw new Error("local pedido");
    d = await nvidia("chat/completions", { ...corpo, model: CHAT });
    via = CHAT;
  } catch (e) {
    if (!soLocal) console.error(e);
    const r = await fetch(`${LOCAL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...corpo, model: LOCAL_MODELO }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!r.ok) throw new Error(`ollama: ${r.status} ${(await r.text()).slice(0, 200)}`);
    d = await r.json();
    via = `${LOCAL_MODELO} (local)`;
  }
  const txt: string = d.choices?.[0]?.message?.content ?? "";
  const json = txt.match(/\[[\s\S]*\]/)?.[0];
  const rotulos: Rotulos = {};
  if (json) for (const x of JSON.parse(json)) rotulos[Number(x.id)] = { gravidade: String(x.gravidade), ruido: !!x.ruido, resumo: String(x.resumo ?? "") };
  return { rotulos, via };
}

// ---------- servidor ----------

const texto = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const server = new McpServer({ name: "triagem", version: "0.1.0" });

server.registerTool(
  "consultar_problemas",
  {
    description:
      "Antes de investigar um erro de log, consulte se ele já foi resolvido: busca por significado nas notas Problemas/ do Obsidian " +
      `e devolve as notas mais parecidas, com causa e solução. Score >= ${CORTE} = provavelmente o mesmo problema. O texto é mascarado (LGPD) antes de sair da máquina.`,
    inputSchema: {
      erro: z.string().describe("mensagem de erro ou trecho do log"),
      limite: z.number().int().min(1).max(10).optional().describe("quantas notas devolver (padrão 3)"),
    },
  },
  async ({ erro, limite }) => {
    const [res] = await consultar([erro], limite ?? 3);
    const linhas = await Promise.all(res!.map(async (r) =>
      `${r.score >= CORTE ? "✅" : "·"} ${r.score.toFixed(2)}  [[${r.nota}]]` + (r.score >= CORTE ? `\n${await solucao(r.arquivo)}` : "")
    ));
    return texto(linhas.join("\n\n"));
  },
);

server.registerTool(
  "triar_log",
  {
    description:
      "Use em vez de ler um log grande: agrupa os erros por assinatura (local), classifica gravidade e ruído com um modelo grátis da NVIDIA " +
      "e diz quais já têm nota em Problemas/. Devolve uma lista curta; investigue só os grupos novos e relevantes. " +
      "Passe o texto do log ou o caminho de um arquivo. O texto é mascarado (LGPD) antes de sair da máquina.",
    inputSchema: {
      log: z.string().optional().describe("texto do log"),
      arquivo: z.string().optional().describe("caminho absoluto de um arquivo de log (lê as últimas 5000 linhas)"),
      projeto: z.string().optional().describe("diretório do projeto, para mascarar também os valores do .env dele"),
      local: z.boolean().optional().describe("true = nada sai da máquina: classifica no ollama local e pula a consulta às notas"),
    },
  },
  async ({ log, arquivo, projeto, local }) => {
    let bruto = log ?? "";
    if (arquivo) bruto = (await Deno.readTextFile(arquivo)).split("\n").slice(-5000).join("\n");
    if (!bruto.trim()) return texto("passe `log` ou `arquivo`");
    const grupos = agrupar(mascarar(bruto, projeto)).slice(0, 30); // mascara antes: nem a NVIDIA nem o Claude veem os dados
    if (!grupos.length) return texto("nenhum erro encontrado no log");
    const [{ rotulos, via }, notas] = await Promise.all([
      classificar(grupos, !!local).catch((e) => (console.error(e), { rotulos: {} as Rotulos, via: "nenhum (NVIDIA e ollama falharam)" })),
      local ? [] : consultar(grupos.map((g) => g.exemplo), 1).catch((e) => (console.error(e), [] as Awaited<ReturnType<typeof consultar>>)),
    ]);
    const ordem = ["critico", "alto", "medio", "baixo"];
    const linhas = grupos.map((g, i) => {
      const r = rotulos[i + 1];
      const n = notas[i]?.[0];
      return {
        peso: r?.ruido ? 9 : ordem.indexOf(r?.gravidade ?? "") === -1 ? 5 : ordem.indexOf(r!.gravidade),
        texto: `#${i + 1} ${r ? (r.ruido ? "ruído" : r.gravidade) : "?"} · ${g.vezes}x · ${r?.resumo ?? ""}\n` +
          `   ${g.assinatura.slice(0, 160)}\n` +
          (local ? "" : n && n.score >= CORTE ? `   ✅ já conhecido: [[${n.nota}]] (${n.score.toFixed(2)})` : "   🆕 sem nota"),
      };
    });
    linhas.sort((a, b) => a.peso - b.peso);
    const total = grupos.reduce((s, g) => s + g.vezes, 0);
    const saida =
      `${total} erros em ${grupos.length} grupos (${bruto.split("\n").length} linhas lidas fora do Claude) · classificado por ${via}` +
        (local ? " · consulta às notas pulada (local)" : "") + ".\n\n" +
        linhas.map((l) => l.texto).join("\n") +
        "\n\nPara ver um grupo inteiro, peça o trecho do log; para um conhecido, leia a nota com consultar_problemas.";
    await Deno.mkdir(CACHE, { recursive: true });
    await Deno.writeTextFile(USO, JSON.stringify({ em: new Date().toISOString(), via, lidos: bruto.length, devolvidos: saida.length }) + "\n", { append: true })
      .catch((e) => console.error(e));
    return texto(saida);
  },
);

if (import.meta.main) await server.connect(new StdioServerTransport());

export { agrupar, consultar, indice, mascarar };
