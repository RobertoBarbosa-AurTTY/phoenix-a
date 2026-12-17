/**
 * /teste: the logs panel running the project's tests, with a score and a "corrigir" button.
 *
 * The command is only taken from a task or script named exactly `test`: never guessed,
 * because a project's other test tasks may hit real environments (e2e against homolog).
 * Without one, the tab's agent investigates the repository and answers with a safe command
 * (`TESTE_CMD: …`), which is saved per folder for the next /teste.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

function readJson(path: string): Record<string, any> | undefined {
  try {
    // deno.jsonc may carry comments; strip whole-line ones, which is what people write.
    return JSON.parse(readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, ""));
  } catch {
    return undefined;
  }
}

/** The project's own test command, in watch mode when the runner has one; undefined when there is none. */
export function detectTestCommand(cwd: string): string | undefined {
  for (const f of ["deno.json", "deno.jsonc"]) {
    const deno = readJson(join(cwd, f));
    const task = deno?.tasks?.test;
    if (typeof task === "string" && /\bdeno test\b/.test(task)) return "deno task test";
  }
  const pkg = readJson(join(cwd, "package.json"));
  const script = pkg?.scripts?.test;
  // Must call a test runner: some projects point `test` at the app itself (`bun --watch src/app.ts`).
  if (typeof script !== "string" || !/\b(bun test|deno test|vitest|jest|mocha|ava|tap|playwright test|node --test)\b/.test(script)) return undefined;
  if (/^bun test\b/.test(script) && !/--watch/.test(script)) return `${script} --watch`;
  if (existsSync(join(cwd, "bun.lock")) || existsSync(join(cwd, "bun.lockb"))) return "bun run test";
  return "npm test";
}

/** Where the last run starts: watch modes print a banner on every run. */
export function lastRunStart(lines: string[]): number {
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^bun test v\d|Watcher (Test started|Restarting|File change detected)|^\s*(RERUN|RUN)\s+v\d|^\s*Determining test suites/.test(lines[i]!)) return i;
  }
  return 0;
}

export interface Scoreboard {
  pass: number;
  fail: number;
}

/** The score of the last finished run (bun, deno, jest, vitest); undefined while it runs. */
export function scoreboard(lines: string[]): Scoreboard | undefined {
  let pass: number | undefined;
  let fail: number | undefined;
  for (const l of lines.slice(lastRunStart(lines))) {
    let m: RegExpMatchArray | null;
    if ((m = l.match(/^\s*(\d+) pass\s*$/))) pass = Number(m[1]);
    else if ((m = l.match(/^\s*(\d+) fail\s*$/))) fail = Number(m[1]);
    else if ((m = l.match(/(?:ok|FAILED) \| (\d+) passed.*?\| (\d+) failed/))) [pass, fail] = [Number(m[1]), Number(m[2])];
    else if ((m = l.match(/^\s*Tests:?\s+(.*)$/)) && /passed|failed/.test(m[1]!)) {
      pass = Number(m[1]!.match(/(\d+) passed/)?.[1] ?? 0);
      fail = Number(m[1]!.match(/(\d+) failed/)?.[1] ?? 0);
    }
  }
  return pass === undefined && fail === undefined ? undefined : { pass: pass ?? 0, fail: fail ?? 0 };
}

const MAX_FALHAS = 200;

/** The last run without the passing lines: the failures with their errors and stacks, for the agent. */
export function falhas(lines: string[]): string {
  const run = lines.slice(lastRunStart(lines)).filter((l) => !/^\s*(\(pass\)|✓|√)|\.\.\. ok \(/.test(l) && l.trim());
  return run.slice(-MAX_FALHAS).join("\n");
}

/** Commands found by the agent, per folder. */
export const testsFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "testes.json");

function readSaved(file: string): Record<string, string> {
  return (readJson(file) as Record<string, string> | undefined) ?? {};
}

export function savedTestCommand(cwd: string, file = testsFile): string | undefined {
  return readSaved(file)[cwd];
}

/** Saves (or, with undefined, forgets) the command of a folder. */
export function saveTestCommand(cwd: string, cmd: string | undefined, file = testsFile): void {
  const all = readSaved(file);
  if (cmd) all[cwd] = cmd;
  else delete all[cwd];
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(all, null, 2) + "\n");
  } catch {
    // A convenience: the next /teste just asks again.
  }
}

export const TEST_MARK = "TESTE_CMD:";

/** What the agent is asked when the project has no `test` task. */
export function discoveryPrompt(cwd: string): string {
  return [
    `[/teste] Este projeto (${cwd}) não tem uma task/script \`test\`. Descubra como rodar os testes dele com segurança e me devolva o comando.`,
    "",
    "Regras (segurança acima de cobertura):",
    "1. Procure os arquivos de teste e a configuração (deno.json, package.json, vitest/jest config, pastas de teste). Não edite nenhum arquivo.",
    "2. Deixe de fora todo teste que toque coisa real: banco (sequelize, prisma, knex, mysql, redis), HTTP/API, filas, envio de mensagem/e-mail, e pastas e2e/integration. Leia os imports na dúvida.",
    "3. Se o executor tiver permissões (Deno), não use -A: use só --allow-read --allow-env (sem rede e sem escrita). Use --env-file só com um arquivo que já existe, e só se os testes precisarem das variáveis.",
    "4. Inclua o modo watch se o executor tiver (--watch).",
    "5. Rode o comando UMA vez, sem watch, só se o executor bloquear rede e escrita (Deno sem -A); senão, não rode.",
    "6. Responda curto: o que ficou de fora e por quê, e o scoreboard se rodou. A ÚLTIMA linha deve ser exatamente:",
    `${TEST_MARK} <comando completo, numa linha só, sem crases>`,
    `ou, se não houver testes seguros: ${TEST_MARK} nenhum`,
  ].join("\n");
}

/** A Deno command the agent found must keep network and writes blocked (rule 3 of the prompt). */
export function unsafeDeno(cmd: string): boolean {
  return /\bdeno\b/.test(cmd) && /(^|\s)(-A|--allow-all|--allow-net|--allow-write|--allow-run|--allow-ffi|--allow-sys)\b/.test(cmd);
}

/** The command in the agent's answer; undefined when it gave none (or said "nenhum"). */
export function parseTestCmd(answer: string): string | undefined {
  const lines = answer.split("\n").map((l) => l.trim().replace(/^[`*]+|[`*]+$/g, "").trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.startsWith(TEST_MARK)) continue;
    const cmd = lines[i]!.slice(TEST_MARK.length).replace(/^[\s`*]+|[\s`*]+$/g, "");
    return cmd && !/^nenhum\b/i.test(cmd) ? cmd : undefined;
  }
  return undefined;
}
