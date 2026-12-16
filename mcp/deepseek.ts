// MCP "deepseek": o Claude (orquestrador) terceiriza tarefas só de texto para o DeepSeek grátis do SandBase.
// - resumir_documentar (chave A): documentação, resumos e classificações.
// - extrair (chave B): extração de informações e tarefas auxiliares.
// Cada chave do SandBase free tem 200 requisições por dia UTC; a chave A é a mesma das abas `free` do Phoenix A,
// então a cota dela é dividida com elas (o SandBase recusa com 429 quando acaba).
// Os arquivos são lidos aqui, fora do Claude, e tudo que sai da máquina passa pelo mascarar() do triagem.
// - delegar_codigo: roda o DeepClaude (claude -p no DeepSeek pago) numa cópia do repositório (git worktree), roda o teste
//   e devolve um patch; aplicar_delegacao / descartar_delegacao decidem se ele entra na pasta do usuário.
// Uso: deno run --node-modules-dir=none --allow-net=api.sandbase.ai --allow-read --allow-write=~/.cache/deepseek --allow-env --allow-run=claude,git,sh mcp/deepseek.ts
import { McpServer } from "npm:@modelcontextprotocol/sdk@1.17.4/server/mcp.js";
import { StdioServerTransport } from "npm:@modelcontextprotocol/sdk@1.17.4/server/stdio.js";
import { z } from "npm:zod@3.25.76";
import { join } from "jsr:@std/path@1.1.2";
import { mascarar } from "./triagem.ts";

const HOME = Deno.env.get("HOME")!;
const CONFIG = join(HOME, ".config/phoenix-a");
const CACHE = join(HOME, ".cache/deepseek");
const USO = join(CACHE, "uso.jsonl"); // uma linha por chamada: em, chave (A, B ou pago), status, tokens, custo, duração e o pedido mascarado; lido pelo ctrl+d e pelo /rastro do Phoenix A
const DELEGACOES = join(CACHE, "delegacoes.jsonl"); // um evento por linha do ciclo de cada delegação (criada, aplicada, descartada); lido pelo ctrl+d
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

/** Quanto do pedido (já mascarado) fica no registro de uso, para o /rastro mostrar o que foi pedido. */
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
  /** Código de saída do teste rodado por este MCP; ausente quando nenhum teste foi informado. */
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
  if ((await usadas(c)) >= LIMITE) throw new Error(`cota da chave ${c} esgotada (${LIMITE}/${LIMITE}); zera às ${zeraAs()}`);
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
  if (r.status === 429) throw new Error(`SandBase recusou por cota/ritmo (429) na chave ${c}; a cota diária zera às ${zeraAs()}`);
  if (!r.ok) throw new Error(`SandBase ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const d = await r.json().catch(() => ({}));
  await registrar(c, r.status, d.usage, traco()).catch((e) => console.error(e));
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

// ---------- delegar_codigo: DeepClaude (Claude Code rodando no DeepSeek pago) edita uma CÓPIA do repositório ----------
// O executor trabalha numa git worktree temporária que parte do estado atual da pasta (com as mudanças não
// commitadas e os arquivos novos). Este MCP roda o teste lá, ele mesmo, e guarda o resultado como patch:
// a pasta do usuário só muda quando o orquestrador chama aplicar_delegacao.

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
  "Trabalhe só dentro do diretório atual. Mexa só no que a tarefa pede, rode o teste ou a checagem indicada e termine com: " +
  "arquivos alterados, resultado do teste e qualquer dúvida ou risco. Se a tarefa exigir decisão de arquitetura ou regra de negócio " +
  "que não está descrita, NÃO invente: pare e explique o que falta. Não faça commit nem push.";

const TRABALHO = join(CACHE, "trabalho"); // worktrees temporárias, uma por delegação
const PATCHES = join(CACHE, "patches"); // <id>.patch + <id>.json, até serem aplicados ou descartados
// Dependências instaladas que o git não versiona: na worktree viram links para as do repositório, para o teste rodar.
const DEPENDENCIAS = ["node_modules", ".venv", "venv", "vendor"];
const DIFF_NA_RESPOSTA = 30_000; // diff maior que isso fica só no arquivo do patch
const dec = (b: Uint8Array) => new TextDecoder().decode(b);

async function gitCmd(cwd: string, ...args: string[]): Promise<{ ok: boolean; saida: string; erro: string }> {
  const r = await new Deno.Command("git", { args, cwd, stdout: "piped", stderr: "piped" }).output().catch(() => undefined);
  return { ok: !!r?.success, saida: r ? dec(r.stdout).trim() : "", erro: r ? dec(r.stderr).trim() : "git não encontrado" };
}
const git = async (cwd: string, ...args: string[]) => (await gitCmd(cwd, ...args)).saida;

/** Roda o comando de teste com sh, com prazo, e devolve o código de saída real. */
async function rodarTeste(cwd: string, comando: string): Promise<{ codigo: number; saida: string; segundos: number }> {
  const t0 = Date.now();
  const proc = new Deno.Command("sh", { args: ["-c", comando], cwd, stdin: "null", stdout: "piped", stderr: "piped" }).spawn();
  const timer = setTimeout(() => proc.kill("SIGKILL"), 10 * 60_000);
  const out = await proc.output();
  clearTimeout(timer);
  return { codigo: out.code, saida: `${dec(out.stdout)}${dec(out.stderr)}`.trim(), segundos: Math.round((Date.now() - t0) / 1000) };
}

const ultimas = (t: string, n: number) => t.split("\n").slice(-n).join("\n");

/** Cria a worktree com o estado atual da pasta; devolve onde ela está e o commit-base do diff. */
async function prepararCopia(raiz: string, id: string): Promise<{ copia: string; base: string; ligadas: string[] }> {
  const head = await gitCmd(raiz, "rev-parse", "HEAD");
  if (!head.ok) throw new Error("o repositório precisa de pelo menos um commit");
  // stash create guarda as mudanças rastreadas num commit sem mexer na pasta nem na lista de stashes.
  const base0 = (await git(raiz, "stash", "create")) || head.saida;
  const copia = join(TRABALHO, id);
  await Deno.mkdir(TRABALHO, { recursive: true });
  const add = await gitCmd(raiz, "worktree", "add", "--detach", copia, base0);
  if (!add.ok) throw new Error(`git worktree add falhou: ${add.erro.slice(0, 300)}`);
  // Arquivos novos ainda não rastreados também vão, num commit só da cópia (sem ref: o git gc limpa depois).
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
      // Deno.symlink exige --allow-write total; o ln do sistema não.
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
      nivel: z.enum(["flash", "pro"]).optional().describe("flash (padrão, barato) ou pro (tarefa maior ou que o flash errou)"),
    },
  },
  async ({ tarefa, diretorio, teste, nivel }) => {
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
    const t0 = Date.now();
    let copia = "";
    try {
      const prep = await prepararCopia(raiz, id);
      copia = prep.copia;
      const ondeTrabalha = join(copia, sub);
      // A tarefa cita caminhos da pasta real: na cópia eles apontam para a worktree.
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
      const pedido = teste ? `${naCopia(tarefa)}\n\nComando de teste: ${naCopia(teste)}` : naCopia(tarefa);
      const args = [
        "-p", pedido,
        "--model", NIVEL[n],
        "--output-format", "json",
        "--permission-mode", "acceptEdits",
        "--strict-mcp-config", // sem MCPs: nem este (recursão) nem os outros
        "--settings", JSON.stringify({ disableAllHooks: true }), // sem hooks de memória/handoff para a sessão do executor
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

      // A prova: o teste roda aqui, fora do executor, e o que vale é o código de saída.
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
      const cabecalho = `${d.result ?? "(sem texto)"}\n\n— DeepClaude ${n} · ${d.num_turns ?? "?"} turnos · ~US$ ${custo.toFixed(4)} (preço de pico)\n\n${prova}`;
      const arquivos = stat ? stat.split("\n").length - 1 : 0; // a última linha do --stat é o resumo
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

export { montar, usadas };
