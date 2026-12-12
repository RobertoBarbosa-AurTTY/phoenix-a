import { AcpSession, type AcpProvider, type MappedTool } from "./acp.js";

/** `copilot` or `copilot:<model>` (e.g. `copilot:gpt-5-mini`) selects this backend. */
export function isCopilotModel(model: string | undefined): boolean {
  return !!model && (model === "copilot" || model.startsWith("copilot:"));
}

/** Tab session ids of Copilot conversations carry this prefix, so no other backend tries to resume one. */
export const COPILOT_SESSION_PREFIX = "copilot:";

const LOGIN_HINT = "Copilot sem login: rode `copilot login` num terminal (ou `gh auth login`).";

/** Secrets files Copilot must never read, the same files the LGPD filter keeps from Claude. */
const DENY = ["read(.env)", "read(.env.*)"];

/**
 * A unified diff of one file (what Copilot sends in a permission request) as Claude Code's
 * Write, Edit or MultiEdit, so the prompt shows the change and undo can restore the file.
 */
export function diffToTool(file: string, diff: string): MappedTool {
  const hunks: { old: string[]; new: string[] }[] = [];
  let created = false;
  let cur: { old: string[]; new: string[] } | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("--- ")) {
      created = line.includes("/dev/null");
      continue;
    }
    if (line.startsWith("+++ ") || line.startsWith("diff --git") || line.startsWith("index ")) continue;
    if (line.startsWith("@@")) {
      cur = { old: [], new: [] };
      hunks.push(cur);
      continue;
    }
    if (!cur || line.startsWith("\\")) continue;
    const body = line.slice(1);
    if (line.startsWith("-")) cur.old.push(body);
    else if (line.startsWith("+")) cur.new.push(body);
    else if (line.startsWith(" ") || line === "") {
      cur.old.push(body);
      cur.new.push(body);
    }
  }
  // A diff ends with a newline, which leaves one empty context line behind.
  for (const h of hunks) {
    while (h.old.length && h.old.at(-1) === "" && h.new.at(-1) === "") {
      h.old.pop();
      h.new.pop();
    }
  }
  if (created) return { name: "Write", input: { file_path: file, content: hunks.flatMap((h) => h.new).join("\n") + "\n" } };
  const edits = hunks.map((h) => ({ old_string: h.old.join("\n"), new_string: h.new.join("\n") }));
  if (edits.length === 1) return { name: "Edit", input: { file_path: file, ...edits[0] } };
  return { name: "MultiEdit", input: { file_path: file, edits } };
}

/** GitHub Copilot CLI as an ACP agent (`copilot --acp --stdio`). */
export const copilotProvider: AcpProvider = {
  agent: "copilot",
  label: "Copilot",
  prefix: COPILOT_SESSION_PREFIX,
  command(model) {
    const args = ["--acp", "--stdio", ...DENY.flatMap((rule) => ["--deny-tool", rule])];
    if (model && model !== "copilot") args.push("--model", model.replace(/^copilot:/, ""));
    return { cmd: "copilot", args };
  },
  // Copilot signs in by itself (its own login or the gh token); a missing login fails session/new.
  loginHint: LOGIN_HINT,
  resultUsage: true,
  tool(u) {
    const raw = u.rawInput;
    // An edit first arrives as a raw apply_patch string; the permission request carries the diff.
    if (raw && typeof raw === "object" && typeof raw.fileName === "string" && typeof raw.diff === "string") {
      return diffToTool(raw.fileName, raw.diff);
    }
    // An edit approved for good asks no more: its finished update still holds the old and new text.
    const done = (u.content ?? []).find((c: any) => c?.type === "diff" && typeof c.path === "string");
    if (done) {
      return done.oldText == null
        ? { name: "Write", input: { file_path: done.path, content: done.newText ?? "" } }
        : { name: "Edit", input: { file_path: done.path, old_string: done.oldText, new_string: done.newText ?? "" } };
    }
    if (!raw || typeof raw !== "object" || !Object.keys(raw).length) return undefined;
    switch (u.kind) {
      case "execute":
        return { name: "Bash", input: { command: raw.command, description: raw.description } };
      case "read":
        if (typeof raw.path === "string") return { name: "Read", input: { file_path: raw.path } };
        break;
      case "search":
        if (typeof raw.pattern === "string") return { name: "Grep", input: { pattern: raw.pattern, path: raw.path } };
        break;
      case "fetch":
        if (typeof raw.url === "string") return { name: "WebFetch", input: { url: raw.url } };
        break;
    }
    return { name: u.title ?? u.kind ?? "tool", input: raw };
  },
};

/** GitHub Copilot over ACP. Reading .env is blocked by --deny-tool rules. */
export class CopilotSession extends AcpSession {
  constructor(options: { cwd: string; model?: string; resume?: string }) {
    super(copilotProvider, options);
  }
}
