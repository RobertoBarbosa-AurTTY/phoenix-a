import { describe, expect, test } from "bun:test";
import { slashSuggestions } from "./suggestions.js";

describe("slashSuggestions", () => {
  test("/deepclaude lists pro and flash", () => {
    const labels = slashSuggestions("deepclaude", []).map((s) => s.label);
    expect(labels).toEqual(["/deepclaude pro", "/deepclaude flash"]);
  });
});
