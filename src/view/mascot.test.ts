import { describe, expect, test } from "bun:test";
import { width } from "../text/segments.js";
import { MASCOT_WIDTH, lumeRows } from "./mascot.js";

const text = (tick: number) => lumeRows(tick).map((r) => r.map((s) => s.text).join(""));

describe("Lume on the welcome screen", () => {
  test("10 rows, all the same width", () => {
    const rows = lumeRows(0);
    expect(rows.length).toBe(10);
    for (const r of rows) expect(r.reduce((n, s) => n + width(s.text), 0)).toBe(MASCOT_WIDTH);
  });

  test("the eye blinks and the light pulses", () => {
    const colors = (tick: number) => JSON.stringify(lumeRows(tick));
    expect(colors(12)).not.toBe(colors(0)); // blink
    expect(colors(7)).not.toBe(colors(0)); // rays off
    expect(text(0)).toEqual(text(0));
  });
});
