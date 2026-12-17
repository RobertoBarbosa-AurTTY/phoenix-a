// MCP "deepseek": Claude (the orchestrator) offloads text-only tasks to SandBase's free DeepSeek.
// - resumir_documentar (key A): documentation, summaries and classifications.
// - extrair (key B): information extraction and auxiliary tasks.
// Each SandBase free key has 200 requests per UTC day; key A is the same one used by Phoenix A's `free` tabs,
// so its quota is shared with them (SandBase refuses with 429 when it runs out).
// Files are read here, outside Claude, and everything that leaves the machine goes through triagem's mascarar().
// - delegar_codigo: runs DeepClaude (claude -p on paid DeepSeek) in a copy of the repository (git worktree), runs the test
//   and returns a patch; aplicar_delegacao / descartar_delegacao decide whether it enters the user's folder.
// Usage: deno run --node-modules-dir=none --allow-net=api.sandbase.ai --allow-read --allow-write=~/.cache/deepseek --allow-env --allow-run=claude,git,sh mcp/deepseek.ts
import { McpServer } from "npm:@modelcontextprotocol/sdk@1.17.4/server/mcp.js";
import { StdioServerTransport } from "npm:@modelcontextprotocol/sdk@1.17.4/server/stdio.js";
import { z } from "npm:zod@3.25.76";
import { join } from "jsr:@std/path@1.1.2";
import { mascarar } from "./triagem.ts";

const HOME = Deno.env.get("HOME")!;
const CONFIG = join(HOME, ".config/phoenix-a");
const CACHE = join(HOME, ".cache/deepseek");
const USO = join(CACHE, "uso.jsonl"); // one line per call: em, chave (A, B or pago), status, tokens, custo, duration and the masked request; read by ctrl+d and by Phoenix A's /rastro
const DELEGACOES = join(CACHE, "delegacoes.jsonl"); // one event per line in each delegation's lifecycle (criada, aplicada, descartada); read by ctrl+d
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
  } catch { /* falls through to the error below */ }
  throw new Error(
    `chave ${c} ausente em ${caminho}. Salve no terminal: read -rsp 'chave ${c}: ' K && printf '%s\\n' "$K" > ${caminho} && chmod 600 ${caminho} && unset K`,
  );
}

const hojeUtc = () => new Date().toISOString().slice(0, 10);

/** Calls of this key today (UTC day, which is when SandBase resets), counted by this MCP. */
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

const OUTRA: Record<Chave, Chave> = { A: "B", B: "A" };

/** Quota exhausted or rate refused (429): it is the only error that justifies trying the other key. */
class ErroCota extends Error {}

/** Tries the requested key; if its quota ran out, tries the other one before giving up (and only then does Claude do it alone). */
async function comFallback(c: Chave, tentar: (c: Chave) => Promise<string>): Promise<{ saida: string; chave: Chave }> {
  try {
    return { saida: await tentar(c), chave: c };
  } catch (e) {
    if (!(e instanceof ErroCota)) throw e;
    try {
      return { saida: await tentar(OUTRA[c]), chave: OUTRA[c] };
    } catch (e2) {
      if (e2 instanceof ErroCota) throw new Error(`${e.message}; a chave ${OUTRA[c]} também: ${e2.message}`);
      throw e2;
    }
  }
}

// A/B response cache: the same request (with files already read and masked) does not spend another call for 24 h.
const RESPOSTAS = join(CACHE, "respostas");
const CACHE_TTL_MS = 24 * 3600_000;

async function hashPedido(sistema: string, pedido: string, maxTokens: number): Promise<string> {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${sistema}\0${maxTokens}\0${pedido}`));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function lerCache(h: string, agora = Date.now()): Promise<string | undefined> {
  const d = await Deno.readTextFile(join(RESPOSTAS, `${h}.json`)).then(JSON.parse, () => undefined) as { em: number; texto: string } | undefined;
  return d && agora - d.em < CACHE_TTL_MS ? d.texto : undefined;
}

async function gravarCache(h: string, texto: string) {
  await Deno.mkdir(RESPOSTAS, { recursive: true });
  await Deno.writeTextFile(join(RESPOSTAS, `${h}.json`), JSON.stringify({ em: Date.now(), texto }));
}

type Linha = Record<string, unknown>;
const linhasJson = (t: string): Linha[] => t.split("\n").filter(Boolean).flatMap((l) => {
  try {
    return [JSON.parse(l) as Linha];
  } catch {
    return [];
  }
});

/** Warning to the orchestrator when the day is leaning more toward the paid key than the free ones (A and B). */
function avisoUso(uso: Linha[], agora = new Date()): string {
  const dia = agora.toISOString().slice(0, 10);
  const hoje = uso.filter((l) => String(l.em).startsWith(dia));
  const pagos = hoje.filter((l) => l.chave === "pago").length;
  const gratis = hoje.filter((l) => l.chave === "A" || l.chave === "B").length;
  if (pagos < 3 || gratis >= pagos) return "";
  return `⚠ Uso de hoje: ${pagos} chamadas pagas contra ${gratis} grátis (A/B). Use resumir_documentar e extrair para ler, resumir e levantar contexto antes de gastar crédito.`;
}

const JANELA_PRO_MS = 2 * 3600_000;
const PRO_LIVRE = Deno.env.get("DEEPSEEK_MCP_PRO_LIVRE") === "1";

/** Flash failures in this project in the last 2 h: no answer, no change, or a test that did not pass. */
function falhasFlash(eventos: Linha[], projeto: string, agora = Date.now()): number {
  return eventos.filter((e) =>
    e.nivel === "flash" && e.projeto === projeto && agora - Date.parse(String(e.em)) < JANELA_PRO_MS &&
    (e.evento === "falhou" || e.evento === "vazia" || (e.evento === "criada" && typeof e.teste === "number" && e.teste !== 0))
  ).length;
}

type Tokens = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };

/** How much of the request (already masked) stays in the usage log, for /rastro to show what was requested. */
const PEDIDO_NO_LOG = 300;

async function registrar(
  c: Chave | "pago",
  status: number,
  u: Tokens = {},
  extra: { modelo?: string; custo?: number; pedido?: string; ms?: number; id?: string } = {},
) {
  await Deno.mkdir(CACHE, { recursive: true });
  const { pedido, ...resto } = extra;
  const linha = {
    em: new Date().toISOString(), chave: c, status, ...resto, ...(pedido ? { pedido: pedido.slice(0, PEDIDO_NO_LOG) } : {}),
    tokens_in: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), tokens_out: u.output_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0,
  };
  await Deno.writeTextFile(USO, JSON.stringify(linha) + "\n", { append: true });
}

type EventoDelegacao = {
  id: string;
  evento: "criada" | "vazia" | "falhou" | "aplicada" | "descartada";
  nivel?: "flash" | "pro";
  projeto?: string;
  /** Exit code of the test run by this MCP; absent when no test was given. */
  teste?: number;
  turnos?: number;
  custo?: number;
  arquivos?: number;
};

async function registrarDelegacao(e: EventoDelegacao) {
  await Deno.mkdir(CACHE, { recursive: true });
  await Deno.writeTextFile(DELEGACOES, JSON.stringify({ em: new Date().toISOString(), ...e }) + "\n", { append: true });
}

async function chamar(c: Chave, sistema: string, pedido: string, maxTokens: number): Promise<string> {
  if ((await usadas(c)) >= LIMITE) throw new ErroCota(`cota da chave ${c} esgotada (${LIMITE}/${LIMITE}); zera às ${zeraAs()}`);
  const k = chave(c);
  const t0 = Date.now();
  const r = await fetch(API, {
    method: "POST",
    headers: { "x-api-key": k, Authorization: `Bearer ${k}`, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODELO, max_tokens: maxTokens, system: sistema, messages: [{ role: "user", content: pedido }] }),
    signal: AbortSignal.timeout(180_000),
  });
  const traco = () => ({ modelo: MODELO, pedido, ms: Date.now() - t0 });
  if (!r.ok) await registrar(c, r.status, {}, traco()).catch((e) => console.error(e));
  if (r.status === 429) throw new ErroCota(`SandBase recusou por cota/ritmo (429) na chave ${c}; a cota diária zera às ${zeraAs()}`);
  if (!r.ok) throw new Error(`SandBase ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const d = await r.json().catch(() => ({}));
  await registrar(c, r.status, d.usage, traco()).catch((e) => console.error(e));
  return (d.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("").trim();
}

/** Joins the text and files (read here) and masks before leaving the machine. */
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
      const pedido = await montar(tarefa, texto, arquivos, projeto);
      const max = max_tokens ?? 3000;
      const h = await hashPedido(sistema, pedido, max);
      const guardada = await lerCache(h);
      if (guardada !== undefined) return resposta(`${guardada}\n\n— resposta em cache (mesmo pedido nas últimas 24 h): nenhuma chamada gasta`);
      const { saida, chave: usada } = await comFallback(c, (k) => chamar(k, sistema, pedido, max));
      await gravarCache(h, saida).catch((e) => console.error(e));
      const troca = usada !== c ? ` (a chave ${c} esgotou, usei a ${usada})` : "";
      return resposta(`${saida}\n\n— DeepSeek Flash grátis · chave ${usada}${troca} · ${await usadas(usada)}/${LIMITE} hoje (contadas por este MCP)`);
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

// ---------- delegar_codigo: DeepClaude (Claude Code running on paid DeepSeek) edits a COPY of the repository ----------
// The executor works in a temporary git worktree based on the folder's current state (with uncommitted
// changes and new files). This MCP runs the test there itself and stores the result as a patch:
// the user's folder only changes when the orchestrator calls aplicar_delegacao.

const DEEPSEEK_API = "https://api.deepseek.com/anthropic";
const NIVEL = { flash: "deepseek-flash", pro: "deepseek-v4-pro" } as const;
// USD per 1M tokens at peak (src/providers/deepseek.ts); off-peak costs half.
const PRECO = { flash: { hit: 0.006, miss: 0.3, out: 1.2 }, pro: { hit: 0.044, miss: 1.32, out: 3.96 } } as const;
// The executor edits files and runs tests/checks; commit, push and reading .env are blocked.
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
  "Trabalhe só dentro do diretório atual. Mexa só no que a tarefa pede, rode o teste ou a checagem indicada e termine com: " +
  "arquivos alterados, resultado do teste e qualquer dúvida ou risco. Se a tarefa exigir decisão de arquitetura ou regra de negócio " +
  "que não está descrita, NÃO invente: pare e explique o que falta. Não faça commit nem push.";

const TRABALHO = join(CACHE, "trabalho"); // temporary worktrees, one per delegation
const PATCHES = join(CACHE, "patches"); // <id>.patch + <id>.json, until applied or discarded
// Installed dependencies not tracked by git: in the worktree they become links to the repository's, so the test can run.
const DEPENDENCIAS = ["node_modules", ".venv", "venv", "vendor"];
const DIFF_NA_RESPOSTA = 30_000; // a larger diff stays only in the patch file
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

async function gitCmd(cwd: string, ...args: string[]): Promise<{ ok: boolean; saida: string; erro: string }> {
  const r = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "piped" }).output().catch(() => undefined);
  return { ok: !!r?.success, saida: r ? dec(r.stdout).trim() : "", erro: r ? dec(r.stderr).trim() : "git não encontrado" };
}
const git = async (cwd: string, ...args: string[]) => (await gitCmd(cwd, ...args)).saida;

/** Runs the test command with sh, with a timeout, and returns the real exit code. */
async function rodarTeste(cwd: string, comando: string): Promise<{ codigo: number; saida: string; segundos: number }> {
  const t0 = Date.now();
  const proc = new Deno.Command("sh", { args: ["-c", comando], cwd, stdin: "null", stdout: "piped", stderr: "piped" }).spawn();
  const timer = setTimeout(() => proc.kill("SIGKILL"), 10 * 60_000);
  const out = await proc.output();
  clearTimeout(timer);
  return { codigo: out.code, saida: `${dec(out.stdout)}${dec(out.stderr)}`.trim(), segundos: Math.round((Date.now() - t0) / 1000) };
}

const ultimas = (t: string, n: number) => t.split("\n").slice(-n).join("\n");

/** Creates the worktree with the folder's current state; returns where it is and the diff's base commit. */
async function prepararCopia(raiz: string, id: string): Promise<{ copia: string; base: string; ligadas: string[] }> {
  const head = await gitCmd(raiz, "rev-parse", "HEAD");
  if (!head.ok) throw new Error("o repositório precisa de pelo menos um commit");
  // stash create stores tracked changes in a commit without touching the folder or the stash list.
  const base0 = (await git(raiz, "stash", "create")) || head.saida;
  const copia = join(TRABALHO, id);
  await Deno.mkdir(TRABALHO, { recursive: true });
  const add = await gitCmd(raiz, "worktree", "add", "--detach", copia, base0);
  if (!add.ok) throw new Error(`git worktree add falhou: ${add.erro.slice(0, 300)}`);
  // New untracked files go too, in a copy-only commit (no ref: git gc cleans it up later).
  const novos = (await git(raiz, "ls-files", "--others", "--exclude-standard", "-z")).split("\0").filter(Boolean);
  for (const f of novos) {
    const destino = join(copia, f);
    await Deno.mkdir(join(destino, ".."), { recursive: true });
    await Deno.copyFile(join(raiz, f), destino).catch(() => {});
  }
  let base = base0;
  if (novos.length) {
    await gitCmd(copia, "add", "-A");
    const c = await gitCmd(copia, "-c", "user.name=phx", "-c", "user.email=phx@localhost", "commit", "-q", "--no-verify", "-m", "base");
    if (c.ok) base = await git(copia, "rev-parse", "HEAD");
  }
  const ligadas: string[] = [];
  for (const d of DEPENDENCIAS) {
    const origem = join(raiz, d);
    if (await Deno.stat(origem).then((s) => s.isDirectory, () => false)) {
      // Deno.symlink requires full --allow-write; the system's ln does not.
      const ln = await new Deno.Command("sh", { args: ["-c", 'ln -s "$1" "$2"', "ln", origem, join(copia, d)], stderr: "null" }).output();
      if (ln.success) ligadas.push(d);
    }
  }
  return { copia, base, ligadas };
}

async function removerCopia(raiz: string, copia: string) {
  await gitCmd(raiz, "worktree", "remove", "--force", copia);
  await Deno.remove(copia, { recursive: true }).catch(() => {});
  await gitCmd(raiz, "worktree", "prune");
}

server.registerTool(
  "delegar_codigo",
  {
    description:
      "Delega trabalho de código bem delimitado ao DeepClaude (Claude Code rodando no DeepSeek, API paga, bem mais barato que o Claude): " +
      "testes unitários, debug simples, correção de erro isolado, funcionalidade pequena e bem especificada. Ele edita uma CÓPIA do " +
      "repositório (git worktree com o estado atual da pasta); este MCP roda o `teste` na cópia e devolve o código de saída real e o diff. " +
      "A pasta do usuário só muda com aplicar_delegacao. Só use depois que o usuário aprovou a mudança. " +
      "Descreva a tarefa como para um dev júnior: arquivos, o que mudar e critério de pronto; passe sempre o comando de teste. " +
      "Não use para arquitetura nem regra de negócio complexa.",
    inputSchema: {
      tarefa: z.string().describe("o pedido completo e delimitado: arquivos, mudança e critério de pronto"),
      diretorio: z.string().describe("caminho absoluto do repositório (ou de uma pasta dentro dele) onde ele trabalha"),
      teste: z.string().optional().describe("comando que prova a mudança (ex.: bun test src/x.test.ts); roda na cópia, a partir de `diretorio`"),
      contexto: z.string().min(40).describe(
        "contexto já levantado com `extrair` (grátis): arquivos e linhas envolvidos, assinaturas, pontos de chamada, convenções. " +
          "Sem ele o executor paga para explorar o repositório; levante antes com extrair.",
      ),
      nivel: z.enum(["flash", "pro"]).optional().describe("flash (padrão, barato) ou pro; o pro só é aceito depois de 2 falhas do flash neste projeto"),
    },
  },
  async ({ tarefa, diretorio, teste, contexto, nivel }) => {
    const n = nivel ?? "flash";
    let k: string;
    try {
      k = Deno.readTextFileSync(join(CONFIG, "deepseek.key")).trim();
    } catch {
      return { ...resposta("erro: sem chave do DeepSeek em ~/.config/phoenix-a/deepseek.key (use /deepseek no Phoenix A)."), isError: true };
    }
    const top = await gitCmd(diretorio, "rev-parse", "--show-toplevel");
    if (!top.ok) return { ...resposta(`erro: ${diretorio} não é um repositório git; faça a tarefa você mesmo.`), isError: true };
    const raiz = top.saida;
    const sub = diretorio.slice(raiz.length).replace(/^\/+/, "");
    const id = `${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`;
    const projeto = raiz.split("/").pop() ?? raiz;
    if (n === "pro" && !PRO_LIVRE) {
      const falhas = falhasFlash(linhasJson(await Deno.readTextFile(DELEGACOES).catch(() => "")), projeto);
      if (falhas < 2) {
        return {
          ...resposta(`erro: o nível pro só entra depois de 2 falhas do flash neste projeto nas últimas 2 h (houve ${falhas}). Delegue com nivel "flash" e, se errar, reenvie com o erro.`),
          isError: true,
        };
      }
    }
    const t0 = Date.now();
    let copia = "";
    try {
      const prep = await prepararCopia(raiz, id);
      copia = prep.copia;
      const ondeTrabalha = join(copia, sub);
      // The task cites paths in the real folder: in the copy they point to the worktree.
      const naCopia = (t: string) => t.replaceAll(raiz, copia);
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
      const base = `${naCopia(tarefa)}\n\nCONTEXTO (levantado pelo orquestrador):\n${naCopia(contexto)}`;
      const pedido = teste ? `${base}\n\nComando de teste: ${naCopia(teste)}` : base;
      const args = [
        "-p", pedido,
        "--model", NIVEL[n],
        "--output-format", "json",
        "--permission-mode", "acceptEdits",
        "--strict-mcp-config", // no MCP servers: neither this one (recursion) nor the others
        "--settings", JSON.stringify({ disableAllHooks: true }), // no memory/handoff hooks for the executor session
        "--append-system-prompt", EXECUTOR,
        "--allowedTools", ...PERMITIDAS,
        "--disallowedTools", ...NEGADAS,
      ];
      const proc = new Deno.Command("claude", { args, cwd: ondeTrabalha, env, stdin: "null", stdout: "piped", stderr: "piped" }).spawn();
      const timer = setTimeout(() => proc.kill("SIGTERM"), 20 * 60_000);
      const out = await proc.output();
      clearTimeout(timer);
      const bruto = dec(out.stdout);
      let d: { result?: string; is_error?: boolean; num_turns?: number; usage?: Record<string, number> } = {};
      try {
        d = JSON.parse(bruto);
      } catch {
        const erro = dec(out.stderr).slice(-800) || bruto.slice(-800);
        await registrarDelegacao({ id, evento: "falhou", nivel: n, projeto }).catch((e) => console.error(e));
        return { ...resposta(`erro: o DeepClaude não terminou (código ${out.code}).\n${erro}\nNada mudou na pasta do usuário.`), isError: true };
      }
      const u = d.usage ?? {};
      const p = PRECO[n];
      const custo = ((u.cache_read_input_tokens ?? 0) * p.hit + ((u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)) * p.miss +
        (u.output_tokens ?? 0) * p.out) / 1e6;
      await registrar("pago", out.code === 0 ? 200 : out.code, u, { modelo: NIVEL[n], custo, id, pedido: mascarar(tarefa, raiz), ms: Date.now() - t0 }).catch((e) => console.error(e));

      // The proof: the test runs here, outside the executor, and the exit code is what counts.
      let prova = "Sem prova: nenhum comando de teste foi informado. Rode um teste antes de aplicar.";
      let codigoTeste: number | undefined;
      if (teste) {
        const t = await rodarTeste(ondeTrabalha, naCopia(teste));
        codigoTeste = t.codigo;
        prova = t.codigo === 0
          ? `Teste rodado por este MCP: \`${teste}\` → código 0 ✓ (${t.segundos} s)\n${ultimas(t.saida, 5)}`
          : `Teste rodado por este MCP: \`${teste}\` → código ${t.codigo} ✗ FALHOU (${t.segundos} s)\n${ultimas(t.saida, 40)}`;
      }

      const excluir = prep.ligadas.map((l) => `:(exclude)${l}`);
      await gitCmd(copia, "add", "-A", "--", ".", ...excluir);
      const patch = (await gitCmd(copia, "diff", "--cached", "--binary", prep.base)).saida;
      const stat = await git(copia, "diff", "--cached", "--stat", prep.base);
      const aviso = avisoUso(linhasJson(await Deno.readTextFile(USO).catch(() => "")));
      const cabecalho = `${d.result ?? "(sem texto)"}\n\n— DeepClaude ${n} · ${d.num_turns ?? "?"} turnos · ~US$ ${custo.toFixed(4)} (preço de pico)\n\n${prova}${aviso ? `\n\n${aviso}` : ""}`;
      const arquivos = stat ? stat.split("\n").length - 1 : 0; // the last line of --stat is the summary
      if (!patch) {
        await registrarDelegacao({ id, evento: "vazia", nivel: n, projeto, teste: codigoTeste, turnos: d.num_turns, custo }).catch((e) => console.error(e));
        return resposta(`${cabecalho}\n\nO executor não mudou nenhum arquivo. Nada a aplicar.`);
      }
      await registrarDelegacao({ id, evento: "criada", nivel: n, projeto, teste: codigoTeste, turnos: d.num_turns, custo, arquivos }).catch((e) => console.error(e));

      await Deno.mkdir(PATCHES, { recursive: true });
      const arquivo = join(PATCHES, `${id}.patch`);
      await Deno.writeTextFile(arquivo, patch + "\n");
      await Deno.writeTextFile(join(PATCHES, `${id}.json`), JSON.stringify({ raiz, criado: new Date().toISOString() }));
      const diff = patch.length <= DIFF_NA_RESPOSTA ? `\n\`\`\`diff\n${patch}\n\`\`\`` : `\nDiff grande (${patch.length} caracteres): leia em ${arquivo}`;
      return resposta(
        `${cabecalho}\n\nPatch ${id} (a pasta do usuário ainda NÃO mudou):\n${stat}\n${diff}\n\n` +
          `Revise o diff. Se estiver certo e a prova passou, chame aplicar_delegacao com id "${id}"; senão, descartar_delegacao ` +
          `(e, se fizer sentido, delegue de novo com o erro, ou com nivel "pro").`,
      );
    } catch (e) {
      return { ...resposta(`erro: ${(e as Error).message}. Nada mudou na pasta do usuário.`), isError: true };
    } finally {
      if (copia) await removerCopia(raiz, copia);
    }
  },
);

const idValido = z.string().regex(/^[0-9a-z-]+$/).describe("o id do patch devolvido por delegar_codigo");

server.registerTool(
  "aplicar_delegacao",
  {
    description: "Aplica na pasta do usuário o patch de uma delegação já revisada (git apply). Use só depois de revisar o diff e ver a prova passar.",
    inputSchema: { id: idValido },
  },
  async ({ id }) => {
    const arquivo = join(PATCHES, `${id}.patch`);
    const meta = await Deno.readTextFile(join(PATCHES, `${id}.json`)).then(JSON.parse, () => undefined) as { raiz: string } | undefined;
    if (!meta) return { ...resposta(`erro: patch ${id} não existe (já aplicado ou descartado?).`), isError: true };
    const r = await gitCmd(meta.raiz, "apply", "--whitespace=nowarn", arquivo);
    if (!r.ok) {
      return {
        ...resposta(`erro: o patch não entra limpo (a pasta mudou desde a delegação?):\n${r.erro.slice(0, 1200)}\nO patch continua em ${arquivo}.`),
        isError: true,
      };
    }
    await Deno.remove(arquivo).catch(() => {});
    await Deno.remove(join(PATCHES, `${id}.json`)).catch(() => {});
    await registrarDelegacao({ id, evento: "aplicada" }).catch((e) => console.error(e));
    return resposta(`Patch ${id} aplicado em ${meta.raiz}:\n${await git(meta.raiz, "diff", "--stat")}\nPara desfazer, o usuário pode usar git diff/git restore nesses arquivos.`);
  },
);

server.registerTool(
  "descartar_delegacao",
  {
    description: "Descarta o patch de uma delegação que não serve. A pasta do usuário não muda.",
    inputSchema: { id: idValido },
  },
  async ({ id }) => {
    const existia = await Deno.stat(join(PATCHES, `${id}.json`)).then(() => true, () => false);
    await Deno.remove(join(PATCHES, `${id}.patch`)).catch(() => {});
    await Deno.remove(join(PATCHES, `${id}.json`)).catch(() => {});
    if (existia) await registrarDelegacao({ id, evento: "descartada" }).catch((e) => console.error(e));
    return resposta(`Patch ${id} descartado.`);
  },
);

if (import.meta.main) await server.connect(new StdioServerTransport());

export { avisoUso, comFallback, ErroCota, falhasFlash, hashPedido, lerCache, montar, usadas };
