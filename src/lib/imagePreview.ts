/**
 * Images the agent shows in its answers (`![alt](path)`): finding the file,
 * a cached half-block preview for the chat, and opening it full size.
 *
 * Previews are made in the background (ImageMagick). Rendering asks for one
 * with `previewFor`; until it is ready the chat shows only the caption, and
 * `onPreviewReady` listeners are told to redraw when it arrives.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { type ImageThumb, thumbFromFile } from "./image.js";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;

/** True when `src` names an image file by its extension (local path or URL). */
export const looksLikeImage = (src: string): boolean => IMAGE_EXT.test(src.split(/[?#]/)[0]!);

/**
 * The image file `src` points to: absolute, `~/…`, `file://…`, or relative to
 * one of `roots` (the tab's directory, the agent's session folder). Undefined
 * for URLs and files that do not exist.
 */
export function resolveImage(src: string, roots: string[]): string | undefined {
  let p = src.trim().replace(/^<|>$/g, "");
  if (/^file:\/\//.test(p)) p = decodeURIComponent(p.slice(7));
  if (/^[a-z]+:\/\//i.test(p) || !looksLikeImage(p)) return undefined;
  if (p === "~" || p.startsWith("~/")) p = join(homedir(), p.slice(1));
  const candidates = isAbsolute(p) ? [p] : roots.map((r) => resolve(r, p));
  return candidates.find((c) => {
    try {
      return existsSync(c) && statSync(c).isFile();
    } catch {
      return false;
    }
  });
}

const previews = new Map<string, ImageThumb | "loading" | "failed">();
const listeners = new Set<() => void>();
let version = 0;

/** Changes whenever a preview finishes; part of render cache keys. */
export const previewVersion = (): number => version;

/** Calls `fn` when a preview becomes ready; returns the unsubscribe function. */
export function onPreviewReady(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The preview of an image file if it is ready; starts making it otherwise. */
export function previewFor(path: string): ImageThumb | undefined {
  const hit = previews.get(path);
  if (hit && typeof hit !== "string") return hit;
  if (!hit) {
    previews.set(path, "loading");
    void thumbFromFile(path).then((thumb) => {
      previews.set(path, thumb ?? "failed");
      version++;
      for (const fn of listeners) fn();
    });
  }
  return undefined;
}

/** Viewers tried in order; xdg-open last, since a broken default handler is common. */
const VIEWERS = ["viewnior", "feh", "eog", "nsxiv", "sxiv", "imv", "ristretto", "gwenview", "xdg-open"];
let viewer: string | null | undefined;

function findViewer(): string | null {
  if (viewer === undefined) {
    viewer = VIEWERS.find((v) => spawnSync("sh", ["-c", `command -v ${v}`], { stdio: "ignore" }).status === 0) ?? null;
  }
  return viewer;
}

/** Opens the image in a desktop viewer, detached; returns the viewer used, or undefined if none. */
export function openImage(path: string): string | undefined {
  const v = findViewer();
  if (!v) return undefined;
  const p = spawn(v, [path], { detached: true, stdio: "ignore" });
  p.on("error", () => {});
  p.unref();
  return v;
}
