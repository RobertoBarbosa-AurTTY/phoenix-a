import { homedir } from "node:os";
import { join } from "node:path";

/** Claude Code keeps one JSONL file per session under this folder. */
export function projectDir(cwd: string): string {
  return join(homedir(), ".claude", "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
}
