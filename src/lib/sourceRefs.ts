import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { Seg } from "../text/segments.js";

/** `src/services/order.ts:42:13`, `/abs/path/x.js:10`, `(file:///app/dist/a.js:3:9)` */
const REF =
  /(?:file:\/\/)?((?:\/|\.{1,2}\/)?(?:[\w@.+-]+\/)*[\w@.+-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|sql|py|go|rs|c|h|java|rb|php|vue|sh|yml|yaml)):(\d+)(?::(\d+))?/g;

const exists = new Map<string, { ok: boolean; at: number }>();

function fileExists(p: string): boolean {
  const hit = exists.get(p);
  if (hit && Date.now() - hit.at < 10_000) return hit.ok;
  const ok = existsSync(p);
  exists.set(p, { ok, at: Date.now() });
  return ok;
}

export interface SourceRef {
  path: string;
  line: number;
  start: number;
  end: number;
}

/** Code locations in `text` that point at files that exist under (or from) `cwd`. */
export function findRefs(text: string, cwd: string): SourceRef[] {
  const out: SourceRef[] = [];
  for (const m of text.matchAll(REF)) {
    const raw = m[1]!;
    if (raw.includes("node_modules") || raw.startsWith("node:")) continue;
    const abs = isAbsolute(raw) ? raw : resolve(cwd, raw);
    if (!fileExists(abs)) continue;
    out.push({ path: abs, line: Number(m[2]), start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/** Splits segments so code locations become clickable `src:<path>:<line>` links. */
export function linkify(segs: Seg[], cwd: string | undefined, color: string): Seg[] {
  if (!cwd) return segs;
  const out: Seg[] = [];
  for (const seg of segs) {
    const refs = seg.action ? [] : findRefs(seg.text, cwd);
    if (refs.length === 0) {
      out.push(seg);
      continue;
    }
    let last = 0;
    for (const r of refs) {
      if (r.start > last) out.push({ ...seg, text: seg.text.slice(last, r.start) });
      out.push({ ...seg, text: seg.text.slice(r.start, r.end), fg: color, underline: true, action: `src:${r.line}:${r.path}` });
      last = r.end;
    }
    if (last < seg.text.length) out.push({ ...seg, text: seg.text.slice(last) });
  }
  return out;
}

export function readLines(path: string): string[] {
  try {
    return readFileSync(path, "utf8").split("\n");
  } catch {
    return [];
  }
}

export function shortPath(path: string, cwd: string): string {
  const rel = relative(cwd, path);
  return rel.startsWith("..") ? path : rel;
}
