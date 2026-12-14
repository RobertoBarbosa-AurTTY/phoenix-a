import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { clipboardImage, clipboardText } from "./image.js";

async function fakeTools(files: Record<string, string>): Promise<{ dir: string; restore: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "phoenix-clipboard-"));
  const previousPath = process.env.PATH;
  const previousWayland = process.env.WAYLAND_DISPLAY;
  for (const [name, body] of Object.entries(files)) {
    await writeFile(join(dir, name), body);
    await chmod(join(dir, name), 0o755);
  }
  process.env.PATH = dir;
  process.env.WAYLAND_DISPLAY = "test";
  return {
    dir,
    restore: async () => {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      if (previousWayland === undefined) delete process.env.WAYLAND_DISPLAY;
      else process.env.WAYLAND_DISPLAY = previousWayland;
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("clipboard", () => {
  test("reads Wayland images and falls back to X11 for text", async () => {
    const { restore } = await fakeTools({
      "wl-paste":
        "#!/bin/sh\nif [ \"$1\" = \"--list-types\" ]; then printf 'image/png\\n'; exit 0; fi\nif [ \"$1\" = \"--type\" ]; then printf 'fake-image'; exit 0; fi\nexit 1\n",
      xclip:
        "#!/bin/sh\ncase \"$*\" in\n  *TARGETS*) printf 'TARGETS\\nUTF8_STRING\\n' ;;\n  *UTF8_STRING*) printf 'fallback text' ;;\n  *) exit 1 ;;\nesac\n",
      magick: "#!/bin/sh\nif [ \"$1\" = \"identify\" ]; then printf '1 1'; fi\n",
    });
    try {
      const image = await clipboardImage();
      expect(image?.mime).toBe("image/png");
      expect(image?.data).toBe(Buffer.from("fake-image").toString("base64"));
      expect(await clipboardText()).toBe("fallback text");
    } finally {
      await restore();
    }
  });

  test("converts a BMP clipboard image (Windows/WSLg) to PNG", async () => {
    const { restore } = await fakeTools({
      "wl-paste":
        "#!/bin/sh\nif [ \"$1\" = \"--list-types\" ]; then printf 'image/bmp\\n'; exit 0; fi\nif [ \"$1\" = \"--type\" ]; then printf 'fake-bmp'; exit 0; fi\nexit 1\n",
      magick:
        "#!/bin/sh\nif [ \"$1\" = \"identify\" ]; then printf '1 1'; exit 0; fi\nif [ \"$1\" = \"-\" ]; then printf 'fake-png'; exit 0; fi\nexit 1\n",
    });
    try {
      const image = await clipboardImage();
      expect(image?.mime).toBe("image/png");
      expect(image?.data).toBe(Buffer.from("fake-png").toString("base64"));
      expect(await clipboardText()).toBe("");
    } finally {
      await restore();
    }
  });
});
