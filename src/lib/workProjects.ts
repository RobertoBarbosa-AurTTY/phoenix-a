/**
 * Work projects (`/trabalho`): folders whose code must not leave the machine unmasked. There the
 * orchestrator cannot delegate code to DeepSeek (delegar_codigo sends files as they are); the text
 * tools still work, because they mask secrets and personal data first. Kept per machine, like req.json:
 * the same project lives at a different path on each computer.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";

const stateFile = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "phoenix-a", "trabalho.json");

function load(file: string): string[] {
  try {
    const v = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Whether `cwd` is a marked folder or inside one. */
export function isWorkProject(cwd: string, file = stateFile): boolean {
  return load(file).some((p) => cwd === p || cwd.startsWith(p + sep));
}

/** Marks or unmarks `cwd`; returns the new state. */
export function setWorkProject(cwd: string, on: boolean, file = stateFile): boolean {
  const list = load(file).filter((p) => p !== cwd);
  if (on) list.push(cwd);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(list.sort(), null, 2) + "\n");
  return on;
}
