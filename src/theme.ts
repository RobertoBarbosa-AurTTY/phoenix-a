export interface Theme {
  name: string;
  bg: string;
  panel: string;
  selected: string;
  line: string;
  accent: string;
  dim: string;
  text: string;
  white: string;
  green: string;
  blue: string;
  yellow: string;
  purple: string;
  red: string;
  toolBg: string;
  codeBg: string;
  delBg: string;
  addBg: string;
  warnBg: string;
  statusBg: string;
  bubbleUser: string;
  bubbleClaude: string;
}

// "onyx" is the palette of docs/mockup.svg; keep it in sync with the mockup.
export const themes: Theme[] = [
  {
    name: "onyx",
    bg: "#0f1117",
    panel: "#151821",
    selected: "#232736",
    line: "#2a2f3d",
    accent: "#d97757",
    dim: "#6b7280",
    text: "#d1d5db",
    white: "#f3f4f6",
    green: "#7fbf7f",
    blue: "#7aa2f7",
    yellow: "#e0af68",
    purple: "#bb9af7",
    red: "#f7768e",
    toolBg: "#21252f",
    codeBg: "#0b0d12",
    delBg: "#3b1f24",
    addBg: "#1f3b2a",
    warnBg: "#2a2215",
    statusBg: "#1b1e28",
    bubbleUser: "#273248",
    bubbleClaude: "#161922",
  },
  {
    name: "tokyo",
    bg: "#1a1b26",
    panel: "#16161e",
    selected: "#292e42",
    line: "#3b4261",
    accent: "#7aa2f7",
    dim: "#565f89",
    text: "#c0caf5",
    white: "#e5e9f0",
    green: "#9ece6a",
    blue: "#7dcfff",
    yellow: "#e0af68",
    purple: "#bb9af7",
    red: "#f7768e",
    toolBg: "#262b3f",
    codeBg: "#13141c",
    delBg: "#3f2030",
    addBg: "#1e3a2c",
    warnBg: "#2e2a1c",
    statusBg: "#16161e",
    bubbleUser: "#2d3f6b",
    bubbleClaude: "#1f2335",
  },
  {
    name: "gruvbox",
    bg: "#1d2021",
    panel: "#282828",
    selected: "#3c3836",
    line: "#504945",
    accent: "#fe8019",
    dim: "#928374",
    text: "#ebdbb2",
    white: "#fbf1c7",
    green: "#b8bb26",
    blue: "#83a598",
    yellow: "#fabd2f",
    purple: "#d3869b",
    red: "#fb4934",
    toolBg: "#32302f",
    codeBg: "#1a1a1a",
    delBg: "#4a2020",
    addBg: "#2b3a1e",
    warnBg: "#3a3020",
    statusBg: "#282828",
    bubbleUser: "#45403d",
    bubbleClaude: "#282828",
  },
];

export function themeByName(name: string | undefined): Theme {
  return themes.find((t) => t.name === name) ?? themes[0]!;
}
