import { execFile } from "node:child_process";
import { promisify } from "node:util";

export * from "@rakazo/core/plot";

/** Whether an installed font has a character; undefined on a server that cannot list its fonts. */
export async function installedGlyphs(
  fonts: string,
): Promise<((char: string) => boolean) | undefined> {
  const args = ["--format", "%{charset} ", fonts];
  const { stdout } = await promisify(execFile)("fc-list", args, { maxBuffer: 2 ** 26 }).catch(
    () => ({ stdout: "" }),
  );
  if (!stdout.trim()) return undefined;
  const ranges = stdout
    .trim()
    .split(/\s+/)
    .map((range) => range.split("-").map((code) => Number.parseInt(code, 16)));
  return (char) => {
    const code = char.codePointAt(0)!;
    return ranges.some(([from, to = from]) => from! <= code && code <= to!);
  };
}

/** Rasterize a rendered plot SVG to an opaque PNG. The SVG's CSS background is
    not honored by all rasterizers, and a transparent chart is unreadable on
    dark chat themes, so the alpha channel is flattened onto white. */
export async function plotSvgToPng(svg: string): Promise<Buffer> {
  // sharp is a native addon; load it only when an image is processed.
  const { default: sharp } = await import("sharp");
  return sharp(Buffer.from(svg), { density: 144 })
    .flatten({ background: "#ffffff" })
    .png()
    .toBuffer();
}
