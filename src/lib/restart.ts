// ctrl+r: the UI shows an "atualizando" overlay while this pulls the repo (ff-only), checks that
// the new code still builds, and then re-execs phx. If the pull breaks the build, go back to the
// previous commit.
import { execFile, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MAIN = resolve(ROOT, "src/main.tsx");
let pending = false;
let finalMsg: string | undefined;

export const requestRestart = () => {
  pending = true;
};
export const restartRequested = () => pending;

const runAsync = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd: ROOT, encoding: "utf8", timeout: 60_000 }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
const errText = (e: unknown) => String((e as { stderr?: string }).stderr || (e as Error).message).trim().split("\n")[0];

/** Updates from git and validates, reporting each step via `onStatus`; returns and stores the final
 * one-line status. Never throws. */
export async function updateFromGitAsync(onStatus: (msg: string) => void): Promise<string> {
  try {
    const before = await runAsync("git", ["rev-parse", "HEAD"]);
    onStatus("git pull...");
    await runAsync("git", ["pull", "--ff-only"]);
    if ((await runAsync("git", ["rev-parse", "HEAD"])) === before) return (finalMsg = "já estava na versão mais recente");
    onStatus("validando build...");
    try {
      await runAsync("bun", ["build", MAIN, "--target=bun", "--external", "react-devtools-core", "--outfile=/dev/null"]);
      return (finalMsg = "atualizado pelo git");
    } catch (e) {
      try {
        await runAsync("git", ["reset", "--hard", before]);
      } catch {
        /* the restart below reports it */
      }
      return (finalMsg = `atualização não compila (${errText(e)}); voltei para a versão anterior`);
    }
  } catch (e) {
    return (finalMsg = `sem atualizar (${errText(e)}); reiniciando com o código atual`);
  }
}

/** Runs after the UI has closed: the overlay already updated, so just start phx again with the same
 * arguments. */
export function restartPhx(): never {
  if (finalMsg !== undefined) console.log(`phx: ${finalMsg}`);
  const r = spawnSync("bun", ["run", MAIN, ...process.argv.slice(2)], { stdio: "inherit" });
  process.exit(r.status ?? 0);
}
