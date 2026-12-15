// MCP "deepseek": o Claude (orquestrador) terceiriza tarefas só de texto para o DeepSeek grátis do SandBase.
// - resumir_documentar (chave A): documentação, resumos e classificações.
// - extrair (chave B): extração de informações e tarefas auxiliares.
// Cada chave do SandBase free tem 200 requisições por dia UTC; a chave A é a mesma das abas `free` do Phoenix A,
// então a cota dela é dividida com elas (o SandBase recusa com 429 quando acaba).
// Os arquivos são lidos aqui, fora do Claude, e tudo que sai da máquina passa pelo mascarar() do triagem.
// - delegar_codigo: roda o DeepClaude (claude -p no DeepSeek pago) para editar código bem delimitado, sem commit/push.
// Uso: deno run --node-modules-dir=none --allow-net=api.sandbase.ai --allow-read --allow-write=~/.cache/deepseek --allow-env --allow-run=claude,git mcp/deepseek.ts
import { McpServer } from "npm:@modelcontextprotocol/sdk@1.17.4/server/mcp.js";
import { StdioServerTransport } from "npm:@modelcontextprotocol/sdk@1.17.4/server/stdio.js";
import { z } from "npm:zod@3.25.76";
import { join } from "jsr:@std/path@1.1.2";
import { mascarar } from "./triagem.ts";

const HOME = Deno.env.get("HOME")!;
const CONFIG = join(HOME, ".config/phoenix-a");
const CACHE = join(HOME, ".cache/deepseek");
const USO = join(CACHE, "uso.jsonl"); // uma linha por chamada: em, chave (A, B ou pago), status, tokens e custo; lido pelo ctrl+d do Phoenix A
const API = "https://api.sandbase.ai/v1/messages";
const MODELO = Deno.env.get("DEEPSEEK_MCP_MODELO") ?? "deepseek/deepseek-v4.1-flash:free";
const LIMITE = 200;

type Chave = "A" | "B";
const ARQUIVO: Record<Chave, string> = { A: "sandbase.key", B: "sandbase-b.key" };

function chave(c: Chave): string {
  const caminho = join(CONFIG, ARQUIVO[c]);
  try {
    const k = Deno.readTextFileSync(caminho).trim();
    if (k) return k;
  } catch { /* cai no erro abaixo */ }
  throw new Error(
    `chave ${c} ausente em ${caminho}. Salve no terminal: read -rsp 'chave ${c}: ' K && printf '%s\\n' "$K" > ${caminho} && chmod 600 ${caminho} && unset K`,
  );
}

const hojeUtc = () => new Date().toISOString().slice(0, 10);

/** Chamadas desta chave hoje (dia UTC, que é quando o SandBase zera), contadas por este MCP. */
async function usadas(c: Chave): Promise<number> {
  const t = await Deno.readTextFile(USO).catch(() => "");
  const dia = hojeUtc();
  return t.split("\n").filter((l) => l.includes(`"chave":"${c}"`) && l.includes(`"em":"${dia}`)).length;
}

const zeraAs = () => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1))
    .toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
};

type Tokens = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };

async function registrar(c: Chave | "pago", status: number, u: Tokens = {}, extra: { modelo?: string; custo?: number } = {}) {
  await Deno.mkdir(CACHE, { recursive: true });
  const linha = {
    em: new Date().toISOString(), chave: c, status, ...extra,
    tokens_in: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), tokens_out: u.output_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0,
  };
  await Deno.writeTextFile(USO, JSON.stringify(linha) + "\n", { append: true });
}

async function chamar(c: Chave, sistema: string, pedido: string, maxTokens: number): Promise<string> {
  if ((await usadas(c)) >= LIMITE) throw new Error(`cota da chave ${c} esgotada (${LIMITE}/${LIMITE}); zera às ${zeraAs()}`);
  const k = chave(c);
  const r = await fetch(API, {
    method: "POST",
    headers: { "x-api-key": k, Authorization: `Bearer ${k}`, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODELO, max_tokens: maxTokens, system: sistema, messages: [{ role: "user", content: pedido }] }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!r.ok) await registrar(c, r.status).catch((e) => console.error(e));
  if (r.status === 429) throw new Error(`SandBase recusou por cota/ritmo (429) na chave ${c}; a cota diária zera às ${zeraAs()}`);
  if (!r.ok) throw new Error(`SandBase ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const d = await r.json().catch(() => ({}));
  await registrar(c, r.status, d.usage).catch((e) => console.error(e));
  return (d.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("").trim();
}

/** Junta o texto e os arquivos (lidos aqui) e mascara antes de sair da máquina. */
async function montar(tarefa: string, texto?: string, arquivos?: string[], projeto?: string): Promise<string> {
  const partes = [`TAREFA:\n${tarefa}`];
  if (texto) partes.push(`TEXTO:\n${texto}`);
  for (const a of arquivos ?? []) {
    const conteudo = await Deno.readTextFile(a);
    partes.push(`ARQUIVO ${a.replace(/^.*\/(?=[^/]+\/[^/]+$)/, "…/")}:\n${conteudo.slice(0, 200_000)}`);
  }
  return mascarar(partes.join("\n\n"), projeto);
}

const SISTEMA_A =
  "Você é um assistente de documentação de software. Responda em português do Brasil, direto, em Markdown. " +
  "Faça só a tarefa pedida, sem introdução nem conclusão. Termos como ‹SEGREDO›, ‹IP› e ‹INTERNO› são dados mascarados: mantenha-os como estão.";
const SISTEMA_B =
  "Você extrai informações de textos e código. Devolva só o que foi pedido, no formato pedido (JSON, tabela ou lista), " +
  "sem comentários. Se algo não estiver no texto, diga que não está; não invente. " +
  "Termos como ‹SEGREDO›, ‹IP› e ‹INTERNO› são dados mascarados: mantenha-os como estão.";

const resposta = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const entrada = {
  tarefa: z.string().describe("o que fazer, com o formato de saída desejado"),
  texto: z.string().optional().describe("texto de entrada (prefira `arquivos` para não trafegar o conteúdo pelo Claude)"),
  arquivos: z.array(z.string()).optional().describe("caminhos absolutos lidos por este MCP, fora do Claude"),
  projeto: z.string().optional().describe("diretório do projeto, para mascarar também os valores do .env dele"),
  max_tokens: z.number().int().min(100).max(8000).optional().describe("tamanho máximo da resposta (padrão 3000)"),
};

function ferramenta(c: Chave, sistema: string) {
  return async ({ tarefa, texto, arquivos, projeto, max_tokens }: {
    tarefa: string;
    texto?: string;
    arquivos?: string[];
    projeto?: string;
    max_tokens?: number;
  }) => {
    try {
      const saida = await chamar(c, sistema, await montar(tarefa, texto, arquivos, projeto), max_tokens ?? 3000);
      return resposta(`${saida}\n\n— DeepSeek Flash grátis · chave ${c} · ${await usadas(c)}/${LIMITE} hoje (contadas por este MCP)`);
    } catch (e) {
      return { ...resposta(`erro: ${(e as Error).message}. Faça a tarefa você mesmo ou peça ao usuário.`), isError: true };
    }
  };
}

const server = new McpServer({ name: "deepseek", version: "0.1.0" });

server.registerTool(
  "resumir_documentar",
  {
    description:
      "Terceiriza para o DeepSeek grátis (chave A, 200/dia) tarefas só de texto: escrever documentação, README, docstrings, " +
      "resumos de código/logs/diffs e classificações. Use em vez de gastar o Claude com isso; revise o resultado antes de aplicar. " +
      "Passe arquivos pelo caminho para o conteúdo não passar pelo Claude. Tudo é mascarado (LGPD) antes de sair da máquina.",
    inputSchema: entrada,
  },
  ferramenta("A", SISTEMA_A),
);

server.registerTool(
  "extrair",
  {
    description:
      "Terceiriza para o DeepSeek grátis (chave B, 200/dia) extração de informações e tarefas auxiliares: listar campos, " +
      "endpoints, tabelas, dependências, montar JSON/CSV a partir de texto ou código, comparar listas. " +
      "Passe arquivos pelo caminho para o conteúdo não passar pelo Claude. Tudo é mascarado (LGPD) antes de sair da máquina.",
    inputSchema: entrada,
  },
  ferramenta("B", SISTEMA_B),
);

// ---------- delegar_codigo: DeepClaude (Claude Code rodando no DeepSeek pago) edita o repositório ----------

const DEEPSEEK_API = "https://api.deepseek.com/anthropic";
const NIVEL = { flash: "deepseek-flash", pro: "deepseek-v4-pro" } as const;
// USD por 1M tokens no pico (src/providers/deepseek.ts); fora do pico custa metade.
const PRECO = { flash: { hit: 0.006, miss: 0.3, out: 1.2 }, pro: { hit: 0.044, miss: 1.32, out: 3.96 } } as const;
// O executor edita arquivos e roda testes/checagens; commit, push e leitura de .env ficam bloqueados.
const PERMITIDAS = [
  "Read", "Edit", "Write", "Glob", "Grep",
  "Bash(deno test:*)", "Bash(deno check:*)", "Bash(deno lint:*)", "Bash(deno fmt:*)",
  "Bash(bun test:*)", "Bash(bunx tsc:*)", "Bash(npx tsc:*)", "Bash(npm test:*)", "Bash(npm run test:*)",
  "Bash(pytest:*)", "Bash(python3 -m pytest:*)", "Bash(git diff:*)", "Bash(git status:*)", "Bash(ls:*)",
];
const NEGADAS = [
  "Read(./.env)", "Read(./.env.*)", "Read(**/.env)", "Read(**/.env.*)",
  "Bash(git commit:*)", "Bash(git push:*)", "Bash(git reset:*)", "Bash(git checkout:*)", "Bash(rm:*)",
  "Agent", "Task", "WebFetch", "WebSearch",
];
const EXECUTOR =
  "Você é um EXECUTOR chamado pelo orquestrador (outro agente), que já combinou esta tarefa com o usuário. " +
  "Aplique a mudança pedida direto, sem pedir confirmação: não há humano lendo esta sessão. " +
  "Mexa só no que a tarefa pede, rode o teste ou a checagem indicada e termine com: arquivos alterados, " +
  "resultado do teste e qualquer dúvida ou risco. Se a tarefa exigir decisão de arquitetura ou regra de negócio " +
  "que não está descrita, NÃO invente: pare e explique o que falta. Não faça commit nem push.";

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "null" }).output().catch(() => undefined);
  return r?.success ? new TextDecoder().decode(r.stdout).trim() : "";
}

server.registerTool(
  "delegar_codigo",
  {
    description:
      "Delega trabalho de código bem delimitado ao DeepClaude (Claude Code rodando no DeepSeek, API paga, bem mais barato que o Claude): " +
      "testes unitários, debug simples, correção de erro isolado, funcionalidade pequena e bem especificada. Ele EDITA arquivos no " +
      "diretório indicado e roda testes; não faz commit, push nem lê .env. Só use depois que o usuário aprovou a mudança. " +
      "Descreva a tarefa como para um dev júnior: arquivos, o que mudar, critério de pronto e comando de teste. " +
      "Ao terminar, revise o diff (git diff) antes de dar a tarefa por concluída. Não use para arquitetura nem regra de negócio complexa.",
    inputSchema: {
      tarefa: z.string().describe("o pedido completo e delimitado: arquivos, mudança, critério de pronto e comando de teste"),
      diretorio: z.string().describe("caminho absoluto do repositório onde ele trabalha"),
      nivel: z.enum(["flash", "pro"]).optional().describe("flash (padrão, barato) ou pro (tarefa maior ou que o flash errou)"),
    },
  },
  async ({ tarefa, diretorio, nivel }) => {
    const n = nivel ?? "flash";
    let k: string;
    try {
      k = Deno.readTextFileSync(join(CONFIG, "deepseek.key")).trim();
    } catch {
      return { ...resposta("erro: sem chave do DeepSeek em ~/.config/phoenix-a/deepseek.key (use /deepseek no Phoenix A)."), isError: true };
    }
    const antes = await git(diretorio, "status", "--short");
    const env = {
      ANTHROPIC_BASE_URL: DEEPSEEK_API,
      ANTHROPIC_AUTH_TOKEN: k,
      ANTHROPIC_MODEL: NIVEL[n],
      ANTHROPIC_DEFAULT_OPUS_MODEL: NIVEL[n],
      ANTHROPIC_DEFAULT_SONNET_MODEL: NIVEL[n],
      ANTHROPIC_DEFAULT_HAIKU_MODEL: NIVEL[n],
      CLAUDE_CODE_SUBAGENT_MODEL: NIVEL[n],
      ANTHROPIC_API_KEY: "",
    };
    const args = [
      "-p", tarefa,
      "--model", NIVEL[n],
      "--output-format", "json",
      "--permission-mode", "acceptEdits",
      "--strict-mcp-config", // sem MCPs: nem este (recursão) nem os outros
      "--settings", JSON.stringify({ disableAllHooks: true }), // sem hooks de memória/handoff para a sessão do executor
      "--append-system-prompt", EXECUTOR,
      "--allowedTools", ...PERMITIDAS,
      "--disallowedTools", ...NEGADAS,
    ];
    const proc = new Deno.Command("claude", { args, cwd: diretorio, env, stdin: "null", stdout: "piped", stderr: "piped" }).spawn();
    const timer = setTimeout(() => proc.kill("SIGTERM"), 20 * 60_000);
    const out = await proc.output();
    clearTimeout(timer);
    const bruto = new TextDecoder().decode(out.stdout);
    let d: { result?: string; is_error?: boolean; num_turns?: number; usage?: Record<string, number> } = {};
    try {
      d = JSON.parse(bruto);
    } catch {
      const erro = new TextDecoder().decode(out.stderr).slice(-800) || bruto.slice(-800);
      return { ...resposta(`erro: o DeepClaude não terminou (código ${out.code}).\n${erro}`), isError: true };
    }
    const u = d.usage ?? {};
    const p = PRECO[n];
    const custo = ((u.cache_read_input_tokens ?? 0) * p.hit + ((u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)) * p.miss +
      (u.output_tokens ?? 0) * p.out) / 1e6;
    await registrar("pago", out.code === 0 ? 200 : out.code, u, { modelo: NIVEL[n], custo }).catch((e) => console.error(e));
    const depois = await git(diretorio, "status", "--short");
    const stat = await git(diretorio, "diff", "--stat");
    return resposta(
      `${d.result ?? "(sem texto)"}\n\n— DeepClaude ${n} · ${d.num_turns ?? "?"} turnos · ~US$ ${custo.toFixed(4)} (preço de pico)` +
        `\nArquivos (git status) antes:\n${antes || "(limpo)"}\ndepois:\n${depois || "(limpo)"}\n${stat}` +
        `\nRevise com git diff antes de concluir.`,
    );
  },
);

if (import.meta.main) await server.connect(new StdioServerTransport());

export { montar, usadas };
