/**
 * Static tables: the app's own slash commands, the Claude Code commands it
 * describes in completion, effort levels and spinner frames.
 *
 * To add a slash command: list it in LOCAL_COMMANDS (for completion and the
 * description) and handle it in `input/slashCommands.ts`.
 */

export interface Command {
  name: string;
  description: string;
}

/** Commands Phoenix A handles itself; they never reach the backend. */
export const LOCAL_COMMANDS: Command[] = [
  { name: "nova", description: "começa uma conversa nova" },
  { name: "req", description: "testa um endpoint: /req POST localhost:3000/pedidos {\"item\": 1} · -H \"Authorization: Bearer $TOKEN\" · /req repete" },
  { name: "gastos", description: "uso e custo por dia, modelo e computador (ex.: /gastos 30)" },
  { name: "rastro", description: "últimas chamadas: pedido, modelo, tokens, custo, tempo e resultado (ex.: /rastro 50)" },
  { name: "sync", description: "sincroniza agora com seus outros computadores · /sync nome trabalho dá nome a este PC" },
  { name: "trabalho", description: "marca este projeto como do trabalho: o código não vai para o DeepSeek (delegar_codigo desligado) · /trabalho on|off" },
  { name: "filtro", description: "liga/desliga a máscara de segredos e dados pessoais (LGPD)" },
  { name: "logs", description: "painel de logs: /logs <container> ou /logs <comando>" },
  { name: "teste", description: "testes em watch com scoreboard e botão corrigir; sem task `test`, o agente acha os testes seguros · /teste <comando> · /teste novo" },
  { name: "chat", description: "modo CHAT: só conversa, sem ferramentas" },
  { name: "agente", description: "modo AGENTE: lê, edita e roda comandos" },
  { name: "agentes", description: "escolhe o agente (foco, analítico, tutor…) ou edita o .md dele · ^g" },
  { name: "tickets", description: "tickets de demanda no Obsidian: pendentes, finalizar, cancelar · /tickets on|off" },
  { name: "economia", description: "poda saídas antigas de ferramentas no modelo free (sem cache): /economia on|off" },
  { name: "orquestracao", description: "regras e fluxos para todo agente (ex.: ao finalizar → testes → commit → push)" },
  { name: "modelo", description: "troca o modelo desta aba; cada aba tem o seu (ex.: /modelo sonnet, /modelo free)" },
  { name: "deepclaude pro", description: "DeepClaude Pro nesta aba (V4 Pro · API paga por uso)" },
  { name: "deepclaude flash", description: "DeepClaude Flash nesta aba (API paga por uso)" },
  { name: "deepseek", description: "informa a chave de API do DeepSeek num popup (depois: /deepclaude pro ou /deepclaude flash)" },
  { name: "sandbase", description: "informa a chave do SandBase num popup (depois: /modelo free)" },
  { name: "segredo", description: "informa uma senha/token num popup, sem passar pelo chat (ex.: /segredo DB_SENHA)" },
  { name: "esforco", description: "nível de raciocínio: low (econômico), medium, high" },
  { name: "detalhes", description: "mostra/recolhe as etapas de processamento" },
  { name: "tema", description: "troca o tema de cores" },
  { name: "aba", description: "abre uma aba em outro diretório" },
  { name: "fechar", description: "fecha a aba atual" },
  { name: "dashboard", description: "mostra/oculta o painel lateral" },
  { name: "custo", description: "DeepSeek: saldo, custo da conversa e horário de pico" },
  { name: "ajuda", description: "atalhos de teclado" },
  { name: "sair", description: "fecha o Phoenix A" },
];

/** Claude Code commands that work in this mode, with descriptions; others come from the CLI. */
export const CLAUDE_COMMANDS: Record<string, string> = {
  usage: "uso do plano e limites",
  context: "quanto do contexto está ocupado",
  compact: "resume a conversa para liberar contexto",
  cost: "custo e tokens da sessão",
  init: "cria um CLAUDE.md para o projeto",
  review: "revisa um pull request",
  "security-review": "revisão de segurança das mudanças",
  "release-notes": "novidades do Claude Code",
};

/** `/esforco` levels, in the order the command cycles through them. */
export const EFFORTS = ["low", "medium", "high"];

/** The effort level after `current`, wrapping around. */
export const nextEffort = (current: string): string => EFFORTS[(EFFORTS.indexOf(current) + 1) % EFFORTS.length]!;

/** Claude's spinner. */
export const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
