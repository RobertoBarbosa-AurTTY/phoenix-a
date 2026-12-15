import type { Seg } from "../text/segments.js";

/**
 * Lume, the mascot on the welcome screen: a lanternfish. The blue body is DeepSeek, which dives
 * and does the work; the terracotta light on the antenna is Claude, which lights the way and decides.
 * Pixel art drawn with half blocks (▀ ▄): one cell holds two pixels, the top in fg and the bottom in bg.
 * `tick` is the UI frame counter (one step every 120 ms); the loop is 40 ticks: the light pulses,
 * and the eye blinks now and then.
 */
const ART = [
  ".........................Y....",
  ".......................Y.Y.Y..",
  "........................OOO...",
  "....................SSYYOWOYY.",
  "...................S....OOO...",
  "...........DD.....S....Y.Y.Y..",
  "..........DDDDBBBBSBB....Y....",
  ".........BHHHHHHHHBBBBBB......",
  "D.......HHHBBBBBBBBBWWWWB.....",
  "DD.....BBBCBBBBBBBBWWWWWWB....",
  "DDD...BBCBBBBBBBBBBWWWWPWBB...",
  "DDDDD.BBBBBBBBBBBBBWWWPPWBB...",
  "DDDDDDBCBBBBBBBBBBBBWWWWBBB...",
  "DDDDDDBBBBBBBBBBBBKKBBBBBBB...",
  "DDDDD.BBBBBBDDBBBBBBBMBBBMB...",
  "DDD....BBBBBDDDBBBBBBBMMMB....",
  "DD......LLLLLLLLLLLLLLLLL.....",
  "D........LLLLLLLLLLLLLLL......",
  "............LLLLLLLLL.........",
  "..............................",
] as const;

const COLOR: Record<string, string> = {
  B: "#2f5bea", // body
  S: "#2f5bea", // antenna
  H: "#4a7bff", // highlight on the back
  D: "#1b3592", // fins
  L: "#8db0ff", // belly
  W: "#ffffff", // eye
  P: "#0b1630", // pupil
  M: "#0b1630", // mouth
  C: "#7de3f4", // bioluminescent dots
  K: "#d97757", // cheek
  O: "#d97757", // the light
  Y: "#f0a27e", // the light's rays
};

export const MASCOT_WIDTH = ART[0].length;

/** The frame for `tick`: rays on or off (pulse), eye open or closed (blink). */
function frame(tick: number): string[] {
  const k = ((tick % 40) + 40) % 40;
  const blink = k === 12 || k === 13 || k === 31;
  const rays = k % 10 < 6;
  return ART.map((row, y) => {
    let r: string = row;
    if (!rays) r = r.replace(/Y/g, ".");
    // Closed eye: the white and the pupil become body, with a dark line across the middle.
    if (blink && y >= 8 && y <= 12) r = r.replace(/[WP]/g, y === 10 ? "P" : "B");
    return r;
  });
}

/** One row of segments per two pixel rows. */
export function lumeRows(tick: number): Seg[][] {
  const px = frame(tick);
  const rows: Seg[][] = [];
  for (let y = 0; y < px.length; y += 2) {
    const top = px[y]!;
    const bottom = px[y + 1] ?? "";
    const segs: Seg[] = [];
    for (let x = 0; x < MASCOT_WIDTH; x++) {
      const a = COLOR[top[x] ?? "."];
      const b = COLOR[bottom[x] ?? "."];
      const seg: Seg = a ? { text: "▀", fg: a, bg: b } : b ? { text: "▄", fg: b } : { text: " " };
      const last = segs[segs.length - 1];
      if (last && last.fg === seg.fg && last.bg === seg.bg) last.text += seg.text;
      else segs.push(seg);
    }
    rows.push(segs);
  }
  return rows;
}
