import type { Theme } from "../theme.js";
import type { Seg } from "./segments.js";

const KEYWORDS = new Set(
  (
    "abstract as async await break case catch class const continue declare default defer delete do else enum " +
    "export extends false finally fn for from func function go if impl implements import in instanceof interface " +
    "let loop match mod module mut namespace new nil None null of package private protected pub public readonly " +
    "return select self static struct super switch this throw true True False try type typeof undefined union " +
    "unsafe use var void where while with yield def elif except lambda pass raise not and or is then fi done esac " +
    "local echo int char float double long unsigned bool string number boolean any never unknown keyof satisfies"
  ).split(" "),
);

const HASH_COMMENT = new Set(["sh", "bash", "zsh", "shell", "py", "python", "rb", "ruby", "yaml", "yml", "toml", "conf", "make", "makefile", "dockerfile"]);

const TOKEN =
  /(\/\/.*$|\/\*.*?\*\/|#.*$|--.*$)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(\b\d[\d_.xXa-fA-F]*\b)|([A-Za-z_$][\w$]*)(?=\s*\()|([A-Za-z_$][\w$]*)/g;

/** A small, language-agnostic highlighter for code blocks: good enough to read, not a parser. */
export function highlight(line: string, lang: string, t: Theme): Seg[] {
  const l = lang.toLowerCase();
  const hashComments = HASH_COMMENT.has(l);
  const dashComments = l === "sql" || l === "lua" || l === "haskell";
  const segs: Seg[] = [];
  let last = 0;
  for (const m of line.matchAll(TOKEN)) {
    const [tok, comment, str, num, call, word] = m;
    const idx = m.index!;
    if (comment) {
      const isHash = comment.startsWith("#");
      const isDash = comment.startsWith("--");
      if ((isHash && !hashComments) || (isDash && !dashComments)) continue;
    }
    if (idx > last) segs.push({ text: line.slice(last, idx), fg: t.text });
    if (comment) segs.push({ text: tok, fg: t.dim, italic: true });
    else if (str) segs.push({ text: tok, fg: t.green });
    else if (num) segs.push({ text: tok, fg: t.accent });
    else if (call) segs.push({ text: tok, fg: KEYWORDS.has(call) ? t.purple : t.blue });
    else if (word && KEYWORDS.has(word)) segs.push({ text: tok, fg: t.purple });
    else if (word && /^[A-Z]/.test(word)) segs.push({ text: tok, fg: t.yellow });
    else segs.push({ text: tok, fg: t.text });
    last = idx + tok.length;
  }
  if (last < line.length) segs.push({ text: line.slice(last), fg: t.text });
  return segs;
}
