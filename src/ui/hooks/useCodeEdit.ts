/**
 * The code editor inside a chat bubble. Three targets:
 *   - "perm":    a pending permission (Bash command, Edit/Write text) before allowing it;
 *   - "applied": an edit Claude already made, saved back into the file;
 *   - "block":   a code block of Claude's answer, rewritten in the transcript.
 * Every saved change is also queued as context, so Claude knows what you changed.
 */
import { writeFileSync } from "node:fs";
import { relative } from "node:path";
import { useState } from "react";
import { computeDiff } from "../../claude/diff.js";
import { editableField, editedPath, patchedDiff, readOrNull, withEditedField } from "../../claude/edits.js";
import type { ToolBlock } from "../../state/types.js";
import { type CodeEdit, codeBlockAt, langOf, replaceCodeBlock } from "../../view/codeEdit.js";
import { placeCursor } from "../app/keys.js";
import { I } from "../icons.js";
import type { AppCore } from "./useAppCore.js";
import type { Sessions } from "./useSessions.js";
import type { ViewState } from "./useViewState.js";

export function useCodeEdit(core: AppCore, view: ViewState, sessions: Sessions) {
  const { dispatch, tab, notice } = core;
  const [codeEditState, setCodeEditState] = useState<{ tabId: string; ce: CodeEdit } | undefined>(undefined);
  /** The editor open in the active tab, if any. */
  const codeEdit = codeEditState?.tabId === tab.id ? codeEditState.ce : undefined;
  const setCe = (f: (ce: CodeEdit) => CodeEdit) => setCodeEditState((s) => (s ? { ...s, ce: f(s.ce) } : s));
  const close = () => setCodeEditState(undefined);

  const shortFile = (p: unknown) => {
    if (typeof p !== "string") return "";
    const rel = relative(tab.cwd, p);
    return rel.startsWith("..") ? p : rel;
  };

  /** Opens the editor: "perm", "tool:<id>" or "block:<blockId>:<n>". */
  function startCodeEdit(what: string) {
    let ce: CodeEdit | undefined;
    if (what === "perm") {
      const p = tab.permission;
      if (!p) return;
      const file = typeof p.input.file_path === "string" ? p.input.file_path : "";
      const text = editableField(p.input, p.toolName);
      ce = {
        target: { kind: "perm", toolId: p.toolUseId },
        editor: { value: text, cursor: 0 },
        lang: p.toolName === "Bash" ? "sh" : file ? langOf(file) : "json",
        label: file ? shortFile(file) : p.toolName === "Bash" ? "command" : p.toolName,
        original: text,
      };
      view.drafts.current.set(`${tab.id}:before-edit`, view.editor);
    } else if (what.startsWith("tool:")) {
      const b = tab.blocks.find((x): x is ToolBlock => x.kind === "tool" && x.id === what.slice(5));
      if (!b) return;
      const text = editableField(b.input, b.name);
      ce = {
        target: { kind: "applied", toolId: b.id },
        editor: { value: text, cursor: 0 },
        lang: langOf(String(b.input.file_path ?? "")),
        label: shortFile(b.input.file_path),
        original: text,
      };
    } else if (what.startsWith("block:")) {
      const rest = what.slice(6);
      const blockId = rest.slice(0, rest.lastIndexOf(":"));
      const n = rest.slice(rest.lastIndexOf(":") + 1);
      const b = tab.blocks.find((x) => x.kind === "text" && x.id === blockId);
      const found = b && b.kind === "text" ? codeBlockAt(b.text, Number(n)) : undefined;
      if (!found) return;
      ce = {
        target: { kind: "block", blockId, n: Number(n) },
        editor: { value: found.code, cursor: 0 },
        lang: found.lang,
        label: `${found.lang || "code"} block`,
        original: found.code,
      };
    }
    if (ce) setCodeEditState({ tabId: tab.id, ce });
  }

  function saveCodeEdit() {
    const ce = codeEdit;
    if (!ce) return;
    const v = ce.editor.value;
    const changed = v !== ce.original;
    const fence = (code: string) => `\`\`\`${ce.lang}\n${code}\n\`\`\``;

    if (ce.target.kind === "perm") {
      const p = tab.permission;
      if (!p) return close();
      const updated = withEditedField(p.input, p.toolName, v);
      if (!updated) return notice("invalid JSON: fix it or press esc to go back", "error");
      if (changed) {
        const diff = computeDiff(tab.cwd, p.toolName, updated);
        dispatch({ type: "patch-tool", tabId: tab.id, toolId: p.toolUseId, patch: { input: updated, ...(diff ? { diff } : {}) } });
        dispatch({
          type: "add-context",
          tabId: tab.id,
          text: `[The user manually adjusted your ${p.toolName} action${ce.label ? ` on ${ce.label}` : ""} before allowing it. Applied version:\n${fence(v)}]`,
        });
      }
      close();
      return sessions.answerPermission("allow", updated);
    }

    if (!changed) return close();

    if (ce.target.kind === "applied") {
      const id = ce.target.toolId;
      const b = tab.blocks.find((x): x is ToolBlock => x.kind === "tool" && x.id === id);
      const path = b ? editedPath(tab.cwd, b.name, b.input) : undefined;
      if (!b || !path) return close();
      const current = readOrNull(path);
      const after = ce.original;
      let next: string;
      if (current === null) return notice(`${ce.label} no longer exists`, "error");
      if (b.name === "Write") {
        if (current !== after) return notice(`${ce.label} changed after this edit: not saved, so nothing is lost`, "error");
        next = v;
      } else {
        // The edited snippet must still be in the file exactly once, or we could overwrite the wrong place.
        const count = after ? current.split(after).length - 1 : 0;
        if (count !== 1) return notice(`could not find this edit's snippet in ${ce.label} (the file changed since): not saved`, "error");
        next = current.replace(after, () => v);
      }
      try {
        writeFileSync(path, next);
      } catch (err) {
        return notice(`could not save ${ce.label}: ${(err as Error).message}`, "error");
      }
      const input = b.name === "Write" ? { ...b.input, content: v } : { ...b.input, new_string: v };
      dispatch({
        type: "patch-tool",
        tabId: tab.id,
        toolId: id,
        patch: { input, diff: patchedDiff(b.diff, v), ...(b.snapshot ? { snapshot: { ...b.snapshot, after: next } } : {}) },
      });
      dispatch({
        type: "add-context",
        tabId: tab.id,
        text: `[The user manually edited ${ce.label} after your change. The snippet is now:\n${fence(v)}]`,
      });
      notice(`${I.edit} saved to ${ce.label}`);
      return close();
    }

    const { blockId, n } = ce.target;
    const b = tab.blocks.find((x) => x.kind === "text" && x.id === blockId);
    if (!b || b.kind !== "text") return close();
    dispatch({ type: "edit-text-block", tabId: tab.id, blockId, n, text: replaceCodeBlock(b.text, n, v) });
    dispatch({
      type: "add-context",
      tabId: tab.id,
      text: `[The user manually adjusted a code block of your answer. Their version:\n${fence(v)}]`,
    });
    close();
  }

  /** Puts the cursor at line/column (from a click), in the .md editor overlay or the bubble editor. */
  function placeCodeCursor(line: number, col: number | "end") {
    const o = view.overlay;
    if (o?.kind === "agent-edit") return view.setOverlay({ ...o, ce: placeCursor(o.ce, line, col) });
    setCe((c) => placeCursor(c, line, col));
  }

  return { codeEdit, setCe, startCodeEdit, cancelCodeEdit: close, saveCodeEdit, placeCodeCursor };
}

export type CodeEditor = ReturnType<typeof useCodeEdit>;
