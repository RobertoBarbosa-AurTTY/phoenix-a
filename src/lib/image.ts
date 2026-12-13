import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

/** A pasted image: what goes to Claude plus a tiny preview for the chat. */
export interface ImageAttachment {
  mime: string;
  /** base64 */
  data: string;
  width: number;
  height: number;
  bytes: number;
  thumb: ImageThumb;
}

/** Preview drawn with "▀": each cell is two pixels, `top` as fg and `bottom` as bg. */
export interface ImageThumb {
  cols: number;
  rows: { top: string; bottom: string }[][];
  width: number;
  height: number;
}

const MAX_BYTES = 3_500_000;

function run(cmd: string, args: string[], input?: Buffer): Promise<Buffer | undefined> {
  return new Promise((done) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    p.stdout.on("data", (c: Buffer) => chunks.push(c));
    p.on("error", () => done(undefined));
    p.on("close", (code) => done(code === 0 ? Buffer.concat(chunks) : undefined));
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}

/** The clipboard image (PNG/JPEG), if the clipboard holds one. */
export async function clipboardImage(): Promise<ImageAttachment | undefined> {
  const targets = (await run("xclip", ["-selection", "clipboard", "-t", "TARGETS", "-o"]))?.toString() ?? "";
  const mime = ["image/png", "image/jpeg", "image/webp"].find((m) => targets.includes(m));
  if (!mime) return undefined;
  const raw = await run("xclip", ["-selection", "clipboard", "-t", mime, "-o"]);
  if (!raw?.length) return undefined;
  return prepare(raw, mime);
}

export function clipboardText(): Promise<string> {
  return new Promise((done) => {
    execFile("xclip", ["-selection", "clipboard", "-o"], { maxBuffer: 16 * 1024 * 1024 }, (err, out) =>
      done(err ? "" : out),
    );
  });
}

async function prepare(raw: Buffer, mime: string): Promise<ImageAttachment | undefined> {
  let data = raw;
  let type = mime;
  // Big screenshots are re-encoded so they stay under the API's per-image limit.
  if (data.length > MAX_BYTES) {
    const jpeg = await run("magick", ["-", "-resize", "2000x2000>", "-quality", "85", "jpeg:-"], data);
    if (!jpeg) return undefined;
    data = jpeg;
    type = "image/jpeg";
  }
  const size = (await run("magick", ["identify", "-format", "%w %h", "-"], data))?.toString().trim().split(/\s+/);
  const width = Number(size?.[0]) || 0;
  const height = Number(size?.[1]) || 0;
  const thumb = await makeThumb(data, width, height);
  return { mime: type, data: data.toString("base64"), width, height, bytes: data.length, thumb };
}

/** A preview of an image file (for images the agent shows in its answer); undefined if unreadable. */
export async function thumbFromFile(path: string, cols = 48, maxRows = 14): Promise<ImageThumb | undefined> {
  let data: Buffer;
  try {
    data = await readFile(path);
  } catch {
    return undefined;
  }
  const size = (await run("magick", ["identify", "-format", "%w %h", "-"], data))?.toString().trim().split(/\s+/);
  const width = Number(size?.[0]) || 0;
  const height = Number(size?.[1]) || 0;
  if (!width || !height) return undefined;
  return makeThumb(data, width, height, cols, maxRows);
}

async function makeThumb(data: Buffer, width: number, height: number, cols = 36, maxRows = 12): Promise<ImageThumb> {
  const ratio = width && height ? height / width : 0.6;
  // Terminal cells are about twice as tall as wide; each cell holds two pixels vertically.
  const rows = Math.max(2, Math.min(maxRows, Math.round((cols * ratio) / 2)));
  const rgb = await run("magick", ["-", "-resize", `${cols}x${rows * 2}!`, "-depth", "8", "rgb:-"], data);
  const px = (x: number, y: number) => {
    const i = (y * cols + x) * 3;
    if (!rgb || i + 2 >= rgb.length) return "#333333";
    return `#${[rgb[i]!, rgb[i + 1]!, rgb[i + 2]!].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
  };
  const cells = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => ({ top: px(c, r * 2), bottom: px(c, r * 2 + 1) })),
  );
  return { cols, rows: cells, width, height };
}

export function humanBytes(n: number): string {
  return n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.round(n / 1000)} KB`;
}
