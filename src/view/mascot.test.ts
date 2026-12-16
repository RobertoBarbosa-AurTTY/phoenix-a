import { describe, expect, test } from "bun:test";
import { width } from "../text/segments.js";
import { MASCOT_SMALL_WIDTH, MASCOT_WIDTH, lumeRows } from "./mascot.js";

const rowWidth = (r: { text: string }[]) => r.reduce((n, s) => n + width(s.text), 0);

describe("Lume on the welcome screen", () => {
  test("12 rows of the full width; 8 of the small width in a narrow window", () => {
    const rows = lumeRows(0);
    expect(rows.length).toBe(12);
    for (const r of rows) expect(rowWidth(r)).toBe(MASCOT_WIDTH);
    const small = lumeRows(0, 30);
    expect(small.length).toBe(8);
    for (const r of small) expect(rowWidth(r)).toBe(MASCOT_SMALL_WIDTH);
  });

  test("the eye blinks and the light pulses", () => {
    const colors = (tick: number) => JSON.stringify(lumeRows(tick));
    expect(colors(12)).not.toBe(colors(11)); // blink
    expect(colors(20)).not.toBe(colors(0)); // the lure dims halfway through the loop
    expect(colors(40)).toBe(colors(0)); // the loop repeats
  });
});
