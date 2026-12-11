import { spawn } from "node:child_process";

/**
 * Desktop notification (notify-send) plus the X urgency hint on the terminal
 * window, so bspwm marks it urgent. Both are best effort.
 */
export function notify(title: string, body: string, urgent = false): void {
  run("notify-send", ["-a", "claude-tui", "-u", urgent ? "critical" : "normal", "-i", "dialog-information", title, body.slice(0, 300)]);
  const win = process.env.WINDOWID;
  if (win && /^\d+$/.test(win)) run("xdotool", ["set_window", "--urgency", "1", win]);
}

function run(cmd: string, args: string[]): void {
  try {
    const p = spawn(cmd, args, { stdio: "ignore", detached: true });
    p.on("error", () => {});
    p.unref();
  } catch {
    // Missing tool: notifications are optional.
  }
}
