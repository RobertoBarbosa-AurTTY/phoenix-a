import { describe, expect, test } from "bun:test";
import type { Ticket } from "../lib/tickets.js";
import type { Tab } from "../state/types.js";
import { themeByName } from "../theme.js";
import { buildSidebar } from "./sidebarRows.js";

const tab = (): Tab => ({
  id: "t",
  cwd: "/tmp",
  name: "tmp",
  blocks: [],
  busy: false,
  thinking: false,
  queue: [],
  pendingContext: [],
  mcp: [],
  slashCommands: [],
  contextFiles: [],
  tasks: [],
  tokensIn: 0,
  tokensOut: 0,
  cacheRead: 0,
  contextUsed: 0,
  contextWindow: 200_000,
  mode: "agent",
  alwaysAllow: [],
});

const ticket = (id: number, status: Ticket["status"], title: string): Ticket => ({
  id,
  uid: `u${id}`,
  title,
  status,
  project: "p",
  created: "",
  updated: "",
  scope: "",
  result: "",
  path: "",
});

const lines = (rows: ReturnType<typeof buildSidebar>) => rows.map((r) => r.segs.map((s) => s.text).join(""));

describe("sidebar tickets", () => {
  test("history sits right below 'new conversation', before the open section", () => {
    const rows = buildSidebar(
      tab(),
      { focused: false, cursor: 0, tickets: [ticket(3, "open", "Do X")], history: [ticket(2, "done", "Done Y"), ticket(1, "cancelled", "Dropped Z")] },
      40,
      40,
      themeByName("onyx"),
    );
    const text = lines(rows);
    const conv = text.findIndex((l) => l.includes("new conversation"));
    const history = text.findIndex((l) => l.includes("HISTORY"));
    const pending = text.findIndex((l) => l.includes("TICKETS"));
    expect(conv).toBeGreaterThanOrEqual(0);
    expect(history).toBeGreaterThan(conv);
    expect(history).toBeLessThan(pending);
    expect(text.some((l) => l.includes("Done Y"))).toBe(true);
    expect(text.some((l) => l.includes("Dropped Z"))).toBe(true);
  });

  test("no history: no section; more than four: the rest become a counter", () => {
    const none = lines(buildSidebar(tab(), { focused: false, cursor: 0, tickets: [], history: [] }, 40, 40, themeByName("onyx")));
    expect(none.some((l) => l.includes("HISTORY"))).toBe(false);
    const many = lines(
      buildSidebar(tab(), { focused: false, cursor: 0, tickets: [], history: Array.from({ length: 6 }, (_, i) => ticket(i + 1, "done", `T${i + 1}`)) }, 40, 40, themeByName("onyx")),
    );
    expect(many.some((l) => l.includes("… +2"))).toBe(true);
  });
});
