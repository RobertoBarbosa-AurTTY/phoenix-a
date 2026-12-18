/**
 * Claude Code's /usage report, fetched in its own `claude -p` call so it never enters a
 * conversation: /usage is a local command (no model turn, no cost) and answers in about a
 * second. `--safe-mode` skips CLAUDE.md, hooks and MCP servers; no tools are offered.
 */
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

const TIMEOUT_MS = 30_000;

export function fetchUsageReport(): Promise<string> {
  return new Promise((done, fail) => {
    const proc = spawn("claude", ["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--safe-mode", "--tools", ""], {
      cwd: tmpdir(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    const timer = setTimeout(() => proc.kill("SIGKILL"), TIMEOUT_MS);
    proc.stdout.on("data", (b: Buffer) => (out += b.toString()));
    proc.stderr.on("data", (b: Buffer) => (err += b.toString()));
    proc.on("error", (e) => {
      clearTimeout(timer);
      fail(new Error(`could not run claude: ${e.message}`));
    });
    proc.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal) return fail(new Error("claude took too long to answer"));
      try {
        const r = JSON.parse(out) as { result?: unknown; is_error?: boolean };
        if (typeof r.result === "string" && r.result.trim() && !r.is_error) return done(r.result.trim());
        fail(new Error(typeof r.result === "string" && r.result.trim() ? r.result.trim().slice(0, 300) : "claude returned no report"));
      } catch {
        const msg = err.trim().split("\n").find((l) => l.trim());
        fail(new Error(msg ? `claude failed: ${msg.slice(0, 200)}` : `claude failed (exit code ${code})`));
      }
    });
  });
}
