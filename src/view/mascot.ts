import type { Seg } from "../text/segments.js";

/**
 * Lume, the mascot on the welcome screen: a deep-sea anglerfish, "Sombra" look (graphite and purple,
 * red eye). The terracotta lure is Claude, which lights the way and decides; it is also the scene's
 * only warm light, so the head facing it is lit and the body fades into shadow towards the tail.
 *
 * The picture is generated per pixel (no hand-drawn grid): ellipses for the body, a lambert term
 * from the lure, a cool rim from above so the outline does not vanish on a dark background, a
 * hashed skin texture and an ordered-dither halo. Drawn with half blocks (▀ ▄): one cell holds two
 * pixels, the top in fg and the bottom in bg. `tick` is the UI frame counter (one step every 120 ms);
 * the loop is 40 ticks: the lure pulses and the eye blinks now and then. Frames are cached.
 */

type RGB = [number, number, number];
type Pixels = (RGB | null)[][];

const W = 48;
const H = 32;

const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const mix = (a: RGB, b: RGB, t: number): RGB => a.map((v, i) => v + (b[i]! - v) * t) as RGB;
const add = (a: RGB, b: RGB, k: number): RGB => a.map((v, i) => Math.min(255, v + b[i]! * k)) as RGB;
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
/** Deterministic noise for the skin texture. */
const hash = (x: number, y: number) => {
  let h = (x * 374761393 + y * 668265263) ^ 0x5bd1e995;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};
const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
].map((r) => r.map((v) => (v + 0.5) / 16));

const P = {
  skin: hex("#26222e"),
  belly: hex("#2f2a38"),
  fin: hex("#2a1f40"),
  shadow: hex("#0d0b12"), // ambient in the shade
  rim: hex("#7a5fb8"), // cool light from above
  light: hex("#e0784f"), // the lure (Claude)
  core: hex("#fff1e0"),
  eye: hex("#ff4040"),
  spot: hex("#b57bff"), // bioluminescent dots
  tooth: hex("#e9e3d2"),
  mouth: hex("#08060b"),
};

// ---- geometry (x to the right = front; y down)
type Ellipse = { cx: number; cy: number; rx: number; ry: number };
const HEAD: Ellipse = { cx: 28, cy: 18, rx: 13.5, ry: 10.5 };
const REAR: Ellipse = { cx: 15, cy: 18.5, rx: 10, ry: 6.5 };
const JAW: Ellipse = { cx: 35.5, cy: 24, rx: 8.5, ry: 3.2 }; // underbite
const LURE = { x: 42.5, y: 3.5 };
const EYE = { x: 34, y: 13 };

const inEll = (x: number, y: number, e: Ellipse) => ((x - e.cx) / e.rx) ** 2 + ((y - e.cy) / e.ry) ** 2;
const upperLip = (x: number) => 19.6 - (x - 29) * 0.33;
const lowerLip = (x: number) => 22.2 + (x - 29) * 0.12;

/** The mouth: a wedge that opens towards the front, between the upper lip and the jaw. */
const inMouth = (x: number, y: number) => x >= 29 && x <= 42.5 && y > upperLip(x) && y < lowerLip(x);

/** Needle teeth, one pixel wide: x → length, hanging from the upper lip or rising from the lower one. */
const UPPER: Record<number, number> = { 30: 2, 33: 3, 36: 2, 39: 3, 41: 1 };
const LOWER: Record<number, number> = { 31: 1, 34: 2, 37: 3, 40: 2 };
function toothAt(x: number, y: number): boolean {
  const xi = Math.floor(x);
  if (UPPER[xi]) {
    const t = Math.ceil(upperLip(xi + 0.5));
    return y >= t && y < t + UPPER[xi]!;
  }
  if (LOWER[xi]) {
    const b = Math.floor(lowerLip(xi + 0.5));
    return y <= b && y > b - LOWER[xi]!;
  }
  return false;
}

/** The lure's stalk: a quadratic curve from the forehead to the light. */
function stalkAt(x: number, y: number): boolean {
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const bx = (1 - t) ** 2 * 30 + 2 * (1 - t) * t * 33 + t * t * LURE.x;
    const by = (1 - t) ** 2 * 8 + 2 * (1 - t) * t * -1.5 + t * t * LURE.y;
    if (Math.abs(bx - x) < 0.55 && Math.abs(by - y) < 0.55) return true;
  }
  return false;
}

/** The picture at `w` pixels wide (the drawing is defined on a 48×32 grid and sampled at any size). */
function render(glow: number, blink: boolean, w = W): Pixels {
  const s = W / w;
  const h = Math.round(H / s);
  const img: Pixels = [];
  for (let py = 0; py < h; py++) {
    const row: (RGB | null)[] = [];
    for (let px = 0; px < w; px++) {
      const x = (px + 0.5) * s;
      const y = (py + 0.5) * s;
      const dl = Math.hypot(x - LURE.x, y - LURE.y);
      /** A surface point with normal n, lit by the lure (lambert, distance falloff) and a cool rim. */
      const lit = (base: RGB, n: [number, number, number], k = 1): RGB => {
        const L = [LURE.x - x, LURE.y - y, 6] as const;
        const lambert = clamp((n[0] * L[0] + n[1] * L[1] + n[2] * L[2]) / Math.hypot(...L));
        const fall = glow * clamp(1.15 - dl / 30);
        let c = mix(P.shadow, base, 0.55 + 0.45 * n[2]);
        c = add(c, P.rim, clamp(-n[1]) * 0.35 * 0.5);
        return add(c, P.light, lambert * fall * 0.7 * k);
      };

      // the light and its core
      if (dl < 1.6) { row.push(mix(P.core, P.light, clamp(dl / 1.6) * 0.6)); continue; }
      if (dl < 2.6) { row.push(mix(P.light, P.core, 0.15)); continue; }

      const head = inEll(x, y, HEAD);
      const rear = inEll(x, y, REAR);
      const jaw = inEll(x, y, JAW);
      if (head < 1 || rear < 1 || jaw < 1) {
        // normal from the ellipse the point is deepest in
        const e = jaw < Math.min(head, rear) ? JAW : head < rear ? HEAD : REAR;
        const nx = (x - e.cx) / e.rx;
        const ny = (y - e.cy) / e.ry;
        const nz = Math.sqrt(clamp(1 - nx * nx - ny * ny));

        const de = Math.hypot(x - EYE.x, y - EYE.y);
        if (de < 2.2) {
          if (blink) { row.push(Math.abs(y - EYE.y) < 0.6 && de < 1.8 ? mix(P.shadow, P.skin, 0.45) : lit(P.skin, [nx, ny, nz])); continue; }
          if (de < 0.8 && x > EYE.x && y < EYE.y) { row.push(P.core); continue; } // glint
          if (de < 1.4) { row.push(mix(P.mouth, P.eye, 0.25)); continue; } // pupil
          row.push(mix(P.eye, P.mouth, clamp((de - 1.4) / 0.9) * 0.5)); continue; // iris
        }

        if (inMouth(x, y)) {
          row.push(toothAt(x, y) ? mix(P.tooth, P.light, clamp(0.3 - dl / 80)) : mix(P.mouth, P.light, clamp(0.25 - dl / 120) * glow));
          continue;
        }

        // bioluminescent dots along the lateral line
        if (Math.abs(y - (17 + (x - 20) * -0.05)) < 0.5 && px % 3 === 0 && x > 8 && x < 30) { row.push(mix(P.spot, P.skin, 0.15)); continue; }

        // lighter belly, skin texture
        let base = y > HEAD.cy + 3 ? mix(P.skin, P.belly, clamp((y - HEAD.cy - 3) / 6)) : P.skin;
        if (hash(px, py) < 0.18) base = mix(base, P.shadow, 0.35);
        let c = lit(base, [nx, ny, nz]);
        // outline: darker edge, lit from above on top
        if (Math.min(head, rear, jaw) > 0.82) c = ny < -0.3 ? add(c, P.rim, 0.35) : mix(c, P.shadow, 0.45);
        row.push(c);
        continue;
      }

      // tail fan, with rays
      if (x > 1 && x < 7.5 && Math.abs(y - 18.5) < 2 + (7.5 - x) * 1.25 && !(x < 3 && Math.abs(y - 18.5) < 2)) {
        const ray = Math.round(Math.atan2(y - 18.5, 7.5 - x) * 6) % 2 === 0;
        row.push(lit(ray ? P.fin : mix(P.fin, P.shadow, 0.5), [0, (y - 18.5) / 12, 0.8], 0.5));
        continue;
      }
      // pectoral fin
      if (Math.hypot((x - 21) / 4.5, (y - 25.5) / 2.2) < 1 && y > 23) {
        row.push(lit(Math.round(x) % 2 ? P.fin : mix(P.fin, P.shadow, 0.4), [0, 0.3, 0.9], 0.6));
        continue;
      }
      // dorsal spines
      if (y > 6 && y < 8.5 && (Math.round(x) === 22 || Math.round(x) === 25) && inEll(x, y + 2.2, HEAD) < 1) { row.push(lit(P.fin, [0, -1, 0.3])); continue; }

      if (stalkAt(x, y)) { row.push(mix(lit(P.fin, [0.3, -0.6, 0.7]), P.light, clamp(1 - dl / 12) * 0.7)); continue; }

      // halo: ordered dither, denser near the light
      const halo = glow * clamp(1 - (dl - 2.6) / 3.2) * 0.8;
      if (halo > BAYER[py % 4]![px % 4]!) { row.push(mix(P.light, P.shadow, 0.35 + (1 - halo) * 0.45)); continue; }

      row.push(null);
    }
    img.push(row);
  }
  return img;
}

/** Columns on the welcome screen (12 rows), and in a window too narrow for that (8 rows). */
export const MASCOT_WIDTH = 36;
export const MASCOT_SMALL_WIDTH = 24;

const toHex = (c: RGB) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

function toRows(img: Pixels): Seg[][] {
  const rows: Seg[][] = [];
  for (let y = 0; y < img.length; y += 2) {
    const segs: Seg[] = [];
    for (let x = 0; x < img[0]!.length; x++) {
      const a = img[y]![x];
      const b = img[y + 1]?.[x];
      const seg: Seg = a ? { text: "▀", fg: toHex(a), bg: b ? toHex(b) : undefined } : b ? { text: "▄", fg: toHex(b) } : { text: " " };
      if (seg.bg === undefined) delete seg.bg;
      const last = segs[segs.length - 1];
      if (last && last.fg === seg.fg && last.bg === seg.bg) last.text += seg.text;
      else segs.push(seg);
    }
    rows.push(segs);
  }
  return rows;
}

const cache = new Map<string, Seg[][]>();

/**
 * One row of segments per two pixel rows: 12 rows of 36 columns, or 8 of 24 when `maxWidth`
 * is narrower than that.
 */
export function lumeRows(tick: number, maxWidth = Infinity): Seg[][] {
  const k = ((tick % 40) + 40) % 40;
  const blink = k === 12 || k === 13 || k === 31;
  // the lure breathes: 5 glow levels along the loop
  const level = Math.round((0.5 + 0.5 * Math.cos((k / 40) * 2 * Math.PI)) * 4);
  const small = maxWidth < MASCOT_WIDTH;
  const id = `${level}:${blink}:${small}`;
  let rows = cache.get(id);
  if (!rows) {
    rows = toRows(render(0.6 + level * 0.1, blink, small ? MASCOT_SMALL_WIDTH : MASCOT_WIDTH));
    cache.set(id, rows);
  }
  return rows;
}
