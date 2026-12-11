import { PassThrough } from "node:stream";

export interface MouseEvent {
  /** 0-based column and row. */
  x: number;
  y: number;
  kind: "press" | "release" | "wheel-up" | "wheel-down" | "drag";
  button: number;
}

const MOUSE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
const PARTIAL = /\x1b(\[(<[\d;]*)?)?$/;

type TtyStream = PassThrough & {
  isTTY: boolean;
  setRawMode: (mode: boolean) => TtyStream;
  ref: () => TtyStream;
  unref: () => TtyStream;
};

/**
 * Ink reads keys from stdin but knows nothing about mouse reports, which would
 * show up as garbage input. This stream sits between the real stdin and Ink,
 * taking SGR mouse sequences out and handing them to `onMouse`.
 */
export function mouseFilteredStdin(
  onMouse: (e: MouseEvent) => void,
  onFocus: (focused: boolean) => void = () => {},
): NodeJS.ReadStream {
  const real = process.stdin;
  const out = new PassThrough() as TtyStream;
  out.isTTY = true;
  out.setRawMode = (mode) => {
    real.setRawMode(mode);
    return out;
  };
  out.ref = () => {
    real.ref();
    return out;
  };
  out.unref = () => {
    real.unref();
    return out;
  };

  let carry = "";
  real.on("data", (chunk: Buffer) => {
    let text = carry + chunk.toString("utf8");
    carry = "";
    text = text.replace(MOUSE, (_m, b: string, x: string, y: string, end: string) => {
      const code = Number(b);
      const e = { x: Number(x) - 1, y: Number(y) - 1, button: code & 3 };
      if (code & 64) onMouse({ ...e, kind: code & 1 ? "wheel-down" : "wheel-up" });
      else if (code & 32) onMouse({ ...e, kind: "drag" });
      else onMouse({ ...e, kind: end === "M" ? "press" : "release" });
      return "";
    });
    // Focus reports (mode 1004): ESC [ I when the window gains focus, ESC [ O when it loses it.
    text = text.replace(/\x1b\[([IO])/g, (_m, c: string) => {
      onFocus(c === "I");
      return "";
    });
    // A mouse report can be split across reads; keep an unfinished one for the next chunk.
    const partial = text.match(PARTIAL);
    if (partial && partial[0].startsWith("\x1b[<")) {
      carry = partial[0];
      text = text.slice(0, -partial[0].length);
    }
    if (text) out.write(text);
  });
  return out as unknown as NodeJS.ReadStream;
}

export const term = {
  mouseOn: "\x1b[?1000h\x1b[?1002h\x1b[?1006h\x1b[?1004h",
  mouseOff: "\x1b[?1004l\x1b[?1006l\x1b[?1002l\x1b[?1000l",
  /** OSC 11 paints the terminal background, which also covers the window padding. */
  background: (hex: string) => `\x1b]11;${hex}\x07`,
  resetBackground: "\x1b]111\x07",
};
