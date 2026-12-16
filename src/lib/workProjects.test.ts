import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isWorkProject, setWorkProject } from "./workProjects.js";

describe("work projects", () => {
  test("a marked folder covers its subfolders, not its neighbours", () => {
    const file = join(mkdtempSync(join(tmpdir(), "phx-trabalho-")), "trabalho.json");
    expect(isWorkProject("/w/erp", file)).toBe(false);
    setWorkProject("/w/erp", true, file);
    expect(isWorkProject("/w/erp", file)).toBe(true);
    expect(isWorkProject("/w/erp/api", file)).toBe(true);
    expect(isWorkProject("/w/erp-novo", file)).toBe(false);
    setWorkProject("/w/erp", false, file);
    expect(isWorkProject("/w/erp/api", file)).toBe(false);
  });
});
