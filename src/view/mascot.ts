/**
 * The little orange mascot on the welcome screen, drawn with quadrant blocks.
 * `tick` is the UI frame counter (one step every 120 ms); the loop is 40 ticks:
 * it breathes (bobs one row), blinks now and then and waves at the end.
 */
const EYES = " ▐▛███▜▌ ";
const BLINK = " ▐█████▌ ";
const ARMS_DOWN = "▝▜█████▛▘";
const ARMS_UP = ["▖▐▛███▜▌▗", " ▜█████▛ "] as const;
const FEET = ["  ▘▘ ▝▝  ", "  ▝▘ ▝▘  "] as const;

export const MASCOT_WIDTH = 10;

/**
 * Grok's logo on the welcome screen, traced from the official mark (a ring cut
 * by a slash) into quadrant blocks, with its thin strokes thickened so they
 * survive at this size.
 */
const GROK = [
  "                    ▗▞",
  "       ▗▄▄▄▄▄▄▄   ▗▟▀ ",
  "     ▄████▛▀▜█▛▀▗▟█▛  ",
  "   ▗███▀      ▗▟███▌  ",
  "   ███      ▗▟█▀▀██▌  ",
  "   ██▌    ▗▟▛▘   ███  ",
  "   ██▙  ▗▞▀     ▗██▌  ",
  "   ▐██▙        ▄██▛   ",
  "   ▟█▀▗▄▟▙▄▄▄▟███▀    ",
  " ▗▞▀   ▀▀▜███▀▀▘      ",
  "▞▘                    ",
] as const;

/** The Grok logo, static (the trailing blank row keeps the same height as the animated marks). */
export function grokLines(_tick?: number): string[] {
  return [...GROK, ""];
}

/** Copilot's mark on the welcome screen: the goggled helmet, in quadrant blocks. */
const COPILOT = [
  "   ▗▄▄▄▄▄▄▄▄▄▄▄▖   ",
  "  ▐█▀▀▀▀▜█▛▀▀▀▀█▌  ",
  "  ▐█▄▄▄▄▟█▙▄▄▄▄█▌  ",
  " ▟██▀▀▀▀▀▀▀▀▀▀▀██▙ ",
  " ███   ▐▌  ▐▌  ███ ",
  " ▜██▄▄▄▄▄▄▄▄▄▄▄██▛ ",
  "   ▀▀▀▀▀▀▀▀▀▀▀▀▀   ",
] as const;

/** The Copilot mark, breathing like the mascot. */
export function copilotLines(tick: number): string[] {
  const k = ((tick % 40) + 40) % 40;
  return k % 8 >= 4 ? ["", ...COPILOT] : [...COPILOT, ""];
}

export function mascotLines(tick: number): string[] {
  const k = ((tick % 40) + 40) % 40;
  const blink = k === 12 || k === 13 || k === 26;
  const waving = k >= 30;
  const up = waving && k % 4 < 2;
  const head = up ? ARMS_UP[0] : blink ? BLINK : EYES;
  const body = up ? ARMS_UP[1] : ARMS_DOWN;
  const feet = waving ? FEET[k % 4 < 2 ? 0 : 1] : FEET[0];
  const art = [head, body, feet].map((l) => l.padEnd(MASCOT_WIDTH));
  // Breathing: the body sits one row lower for half of each 8-tick beat (not while waving).
  return !waving && k % 8 >= 4 ? ["", ...art] : [...art, ""];
}

/** DeepSeek's whale logo on the welcome screen, traced from the official mark into quadrant blocks. */
const WHALE = [
  "           ▗▄▄▖    █        ",
  "   ▗▄█████████    ▐██▄    ▗▟",
  "  ▟███████████▙▖   ███▙▟███▛",
  " ▟██████████████▙  ▝███████▘",
  "▐█████████████████▖ ▝███▀▀  ",
  "██    ▀▜██████▛▀▜██▙▟██▌    ",
  "██       ▀█████▗ ▝█████▘    ",
  "██▖       ▝▜████▖ ▐████     ",
  "▐█▙         ▜█████████▘     ",
  " ██▙         ▜███████▛      ",
  " ▝██▙    ▄▄   ▜█████▘       ",
  "  ▝▜██▄  ▐██▄  ▀███▙▄       ",
  "    ▀█████████▙▄▟▀▀██▀      ",
  "      ▝▀▜█████▀▀            ",
] as const;

/** The DeepSeek whale, static (the trailing blank row keeps the same height as the animated marks). */
export function deepseekLines(_tick?: number): string[] {
  return [...WHALE, ""];
}
