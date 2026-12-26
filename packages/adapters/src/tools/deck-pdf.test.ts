import { spawnSync } from "node:child_process";
import { DeckSchema } from "@rakazo/contracts/deck";
import { placeDeck } from "@rakazo/core/deck/deck";
import sharp from "sharp";
import { expect, it } from "vitest";
import { deckPdf } from "./deck-pdf.js";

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
    const pdf = await deckPdf(placeDeck(deck).slides, pictures, new AbortController().signal);
    const text = Buffer.from(pdf!).toString("latin1");
    expect(text.startsWith("%PDF-")).toBe(true);
    expect(/\/Width 1600\b/.test(text)).toBe(true);
    await expect(deckPdf(placeDeck(deck).slides, pictures, AbortSignal.abort())).rejects.toThrow();
  },
);
