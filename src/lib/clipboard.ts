import { spawn } from "node:child_process";

/** Copies text with xclip/wl-copy when available, falling back to OSC 52. */
export function copyToClipboard(text: string): Promise<boolean> {
  const tools: [string, string[]][] = process.env.WAYLAND_DISPLAY
    ? [["wl-copy", []], ["xclip", ["-selection", "clipboard"]]]
    : [["xclip", ["-selection", "clipboard"]], ["wl-copy", []]];
  return tryTools(tools, text).then((ok) => {
    if (ok) return true;
    process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
    return true;
  });
}

async function tryTools(tools: [string, string[]][], text: string): Promise<boolean> {
  for (const [cmd, args] of tools) {
    const ok = await new Promise<boolean>((done) => {
      const p = spawn(cmd, args, { stdio: ["pipe", "ignore", "ignore"], detached: true });
      p.on("error", () => done(false));
      p.on("spawn", () => {
        p.stdin.end(text);
        p.unref();
        done(true);
      });
    });
    if (ok) return true;
  }
  return false;
}
