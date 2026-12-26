import { spawnSync } from "node:child_process";
import { DeckSchema } from "@rakazo/contracts/deck";
import { placeDeck } from "@rakazo/core/deck/deck";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { deckPdf } from "./deck-pdf.js";

it("makes no PDF that would leave a character out, and names it", async () => {
  const slides = [{ layout: "title", title: "Garden \u{10fffd}" }];
  const deck = DeckSchema.parse({ style: "Clean", slides });
  expect(await deckPdf(placeDeck(deck).slides, {}, new AbortController().signal)).toEqual({
    missing: ["\u{10fffd}"],
  });
});

it("says there is no PDF when the server has no room for its pages", async () => {
  const deck = DeckSchema.parse({ style: "Clean", slides: [{ layout: "title", title: "Plan" }] });
  vi.stubEnv("TMPDIR", "/nowhere/to/write");
  try {
    const pdf = await deckPdf(placeDeck(deck).slides, {}, new AbortController().signal);
    expect(pdf).toEqual({ missing: [] });
  } finally {
    vi.unstubAllEnvs();
  }
});

const installed = spawnSync("rsvg-convert", ["--version"]).status === 0;

it.skipIf(!installed)(
  "draws the slides as a PDF, with smaller copies of their photos",
  async () => {
    const [width, height] = [2400, 1600];
    const bytes = await sharp({ create: { width, height, channels: 3, background: "#0a0" } })
      .jpeg()
      .toBuffer();
    const deck = DeckSchema.parse({
      style: "Clean",
      slides: [
        { layout: "title", title: "Garden <plan> & beds" },
        { layout: "picture", title: "The roof", picture: "roof" },
      ],
    });
    const pictures = { roof: { mimeType: "image/jpeg" as const, bytes, width, height } };
    const { bytes: pdf } = await deckPdf(
      placeDeck(deck).slides,
      pictures,
      new AbortController().signal,
    );
    const text = Buffer.from(pdf!).toString("latin1");
    expect(text.startsWith("%PDF-")).toBe(true);
    expect(/\/Width 1600\b/.test(text)).toBe(true);
    await expect(deckPdf(placeDeck(deck).slides, pictures, AbortSignal.abort())).rejects.toThrow();
  },
);
