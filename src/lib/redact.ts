import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface Redaction {
  text: string;
  count: number;
}

interface Rule {
  re: RegExp;
  to: string | ((...m: string[]) => string);
}

// Order matters: specific secrets before the generic key/value rule.
const RULES: Rule[] = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, to: "‹CHAVE_PRIVADA›" },
  { re: /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, to: "‹JWT›" },
  { re: /\b(Bearer|Basic|Token)\s+[\w.~+/=-]{8,}/g, to: (_m, kind) => `${kind} ‹TOKEN›` },
  {
    re: /\b(sk-[\w-]{20,}|sk-ant-[\w-]{20,}|gh[pousr]_\w{20,}|xox[abpr]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|glpat-[\w-]{20,})\b/g,
    to: "‹CHAVE›",
  },
  { re: /\b([a-z][a-z0-9+.-]*:\/\/)([^:\s/@]+):([^@\s/]+)@/gi, to: (_m, scheme, user) => `${scheme}${user}:‹SENHA›@` },
  {
    re: /(["']?\b(?:password|passwd|pwd|senha|secret|client_secret|token|access_token|refresh_token|api[_-]?key|apikey|access[_-]?key|authorization|cookie|set-cookie)\b["']?\s*[:=]\s*)(["']?)(?!Bearer\b|Basic\b|Token\b|‹)([^"'\s,;}]{3,})\2/gi,
    to: (_m, key, q) => `${key}${q}‹SEGREDO›${q}`,
  },
  {
    re: /(["']?\b(?:cpf|cnpj|rg|telefone|phone|celular|whatsapp|email|e-mail)\b["']?\s*[:=]\s*)(["']?)([^"',;}]{3,}?)\2(?=[\s,;}]|$)/gi,
    to: (_m, key, q) => `${key}${q}‹DADO_PESSOAL›${q}`,
  },
  { re: /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, to: "‹CPF›" },
  { re: /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g, to: "‹CNPJ›" },
  { re: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi, to: "‹EMAIL›" },
  { re: /(?:\+55\s?)?\(\d{2}\)\s?9?\d{4}-?\d{4}\b|\+55\s?\d{2}\s?9?\d{4}-?\d{4}\b/g, to: "‹TELEFONE›" },
];

/** Values typed in the /segredo popup: kept only in memory and masked wherever they show up. */
const secrets = new Map<string, string>();

export function addSecret(name: string, value: string): void {
  secrets.set(value, name);
}

const envCache = new Map<string, { stamp: string; values: [string, string][] }>();

/** Values from the project's .env files, longest first, so they can be masked wherever they show up. */
function envValues(cwd: string): [string, string][] {
  let files: string[] = [];
  try {
    files = readdirSync(cwd).filter((f) => /^\.env(\.|$)/.test(f) && !f.endsWith(".example") && !f.endsWith(".sample"));
  } catch {
    return [];
  }
  const stamp = files.map((f) => `${f}:${safeMtime(join(cwd, f))}`).join("|");
  const hit = envCache.get(cwd);
  if (hit && hit.stamp === stamp) return hit.values;
  const values: [string, string][] = [];
  for (const f of files) {
    let text = "";
    try {
      text = readFileSync(join(cwd, f), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][\w.]*)\s*=\s*(.*)$/);
      if (!m) continue;
      const value = m[2]!.trim().replace(/^(['"])(.*)\1$/, "$2");
      // Short or obvious values (ports, true, localhost) would mask half the log.
      if (value.length < 6 || /^(true|false|null|localhost|development|production|test|\d+)$/i.test(value)) continue;
      values.push([value, m[1]!]);
    }
  }
  values.sort((a, b) => b[0].length - a[0].length);
  envCache.set(cwd, { stamp, values });
  return values;
}

function safeMtime(p: string): number {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

/** Masks secrets and personal data (LGPD) before text leaves the machine. */
export function redact(text: string, cwd: string): Redaction {
  let out = text;
  let count = 0;
  for (const [value, name] of secrets) {
    if (!out.includes(value)) continue;
    const parts = out.split(value);
    count += parts.length - 1;
    out = parts.join(`‹SEGREDO:${name}›`);
  }
  for (const [value, name] of envValues(cwd)) {
    if (!out.includes(value)) continue;
    const parts = out.split(value);
    count += parts.length - 1;
    out = parts.join(`‹ENV:${name}›`);
  }
  for (const rule of RULES) {
    out = out.replace(rule.re, (...m: string[]) => {
      count++;
      return typeof rule.to === "string" ? rule.to : rule.to(...m);
    });
  }
  return { text: out, count };
}
