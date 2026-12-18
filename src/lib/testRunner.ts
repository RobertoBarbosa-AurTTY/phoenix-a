/**
 * /test: the logs panel running the project's tests, with a score and a "fix" button.
 *
 * The command is only taken from a task or script named exactly `test`: never guessed,
 * because a project's other test tasks may hit real environments (e2e against homolog).
 * Without one, the tab's agent investigates the repository and answers with a safe command
 * (`TEST_CMD: …`), which is saved per folder for the next /test.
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

const MAX_FAILURES = 200;

/** The last run without the passing lines: the failures with their errors and stacks, for the agent. */
export function failures(lines: string[]): string {
  const run = lines.slice(lastRunStart(lines)).filter((l) => !/^\s*(\(pass\)|✓|√)|\.\.\. ok \(/.test(l) && l.trim());
  return run.slice(-MAX_FAILURES).join("\n");
}

/** Commands found by the agent, per folder. */
export const testsFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "tests.json");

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
    // A convenience: the next /test just asks again.
  }
}

export const TEST_MARK = "TEST_CMD:";

/** What the agent is asked when the project has no `test` task. */
export function discoveryPrompt(cwd: string): string {
  return [
    `[/test] This project (${cwd}) has no \`test\` task/script. Find out how to run its tests safely and give me the command.`,
    "",
    "Rules (safety over coverage):",
    "1. Look for the test files and the configuration (deno.json, package.json, vitest/jest config, test folders). Do not edit any file.",
    "2. Leave out every test that touches something real: database (sequelize, prisma, knex, mysql, redis), HTTP/API, queues, sending messages/e-mail, and e2e/integration folders. Read the imports when in doubt.",
    "3. If the runner has permissions (Deno), do not use -A: use only --allow-read --allow-env (no network and no writes). Use --env-file only with a file that already exists, and only if the tests need the variables.",
    "4. Include watch mode if the runner has one (--watch).",
    "5. Run the command ONCE, without watch, only if the runner blocks network and writes (Deno without -A); otherwise, do not run it.",
    "6. Answer briefly: what was left out and why, and the score if you ran it. The LAST line must be exactly:",
    `${TEST_MARK} <full command, on one line, without backticks>`,
    `or, if there are no safe tests: ${TEST_MARK} none`,
  ].join("\n");
}

/** A Deno command the agent found must keep network and writes blocked (rule 3 of the prompt). */
export function unsafeDeno(cmd: string): boolean {
  return /\bdeno\b/.test(cmd) && /(^|\s)(-A|--allow-all|--allow-net|--allow-write|--allow-run|--allow-ffi|--allow-sys)\b/.test(cmd);
}

/** The command in the agent's answer; undefined when it gave none (or said "none"). */
export function parseTestCmd(answer: string): string | undefined {
  const lines = answer.split("\n").map((l) => l.trim().replace(/^[`*]+|[`*]+$/g, "").trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.startsWith(TEST_MARK)) continue;
    const cmd = lines[i]!.slice(TEST_MARK.length).replace(/^[\s`*]+|[\s`*]+$/g, "");
    return cmd && !/^none\b/i.test(cmd) ? cmd : undefined;
  }
  return undefined;
}
