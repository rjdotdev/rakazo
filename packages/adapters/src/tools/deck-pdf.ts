import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PlacedSlide } from "@rakazo/core/deck/deck";
import type { DeckPicture } from "@rakazo/core/deck/deck-file";
import { deckPageSvg } from "@rakazo/core/deck/deck-sample";
import { getLogger } from "@rakazo/logging";
import { installedGlyphs } from "./plot-tool.js";

const TIMEOUT_MS = 30_000;
/** The program stores photos unpacked, so together they get this many pixels. */
const PHOTO_PIXELS = 4_700_000;
const PHOTO_MAX_EDGE = 1_600;

/**
 * The placed slides as a PDF, drawn as the samples are. It has no bytes when the server cannot make
 * one, or when it would leave out the `missing` characters.
 */
export async function deckPdf(
  slides: PlacedSlide[],
  pictures: Record<string, DeckPicture>,
  signal: AbortSignal,
): Promise<{ bytes?: Uint8Array; missing: string[] }> {
  let folder: string | undefined;
  try {
    const drawing = {
      hasGlyph: await installedGlyphs(":"),
      pictures: await smallerPictures(slides, pictures),
    };
    const drawn = slides.map((slide) => deckPageSvg(slide, drawing));
    const missing = [...new Set(drawn.flatMap((page) => page.missing))];
    if (missing.length) return { missing };
    folder = await mkdtemp(path.join(tmpdir(), "rakazo-deck-"));
    const pages: string[] = [];
    for (const { svg } of drawn) {
      const page = path.join(folder, `${pages.length + 1}.svg`);
      await writeFile(page, svg);
      pages.push(page);
    }
    const { stdout } = await promisify(execFile)(
      "rsvg-convert",
      ["--unlimited", "-f", "pdf", ...pages],
      { encoding: "buffer", maxBuffer: 2 ** 26, timeout: TIMEOUT_MS, signal },
    );
    return { bytes: stdout, missing };
  } catch (error) {
    signal.throwIfAborted();
    getLogger().warn("a deck was sent without its PDF", { error });
    return { missing: [] };
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true });
  }
}

async function smallerPictures(
  slides: PlacedSlide[],
  pictures: Record<string, DeckPicture>,
): Promise<Record<string, DeckPicture>> {
  const { default: sharp } = await import("sharp");
  const shown = slides.flatMap(({ shapes }) => shapes.filter(({ kind }) => kind === "picture"));
  const edge = Math.min(PHOTO_MAX_EDGE, Math.floor(Math.sqrt(PHOTO_PIXELS / shown.length)));
  const smaller: [string, DeckPicture][] = [];
  for (const [name, picture] of Object.entries(pictures)) {
    const bytes = await sharp(picture.bytes)
      .resize(edge, edge, { fit: "inside", withoutEnlargement: true })
      .toBuffer();
    smaller.push([name, { ...picture, bytes }]);
  }
  return Object.fromEntries(smaller);
}
