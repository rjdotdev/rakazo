import type { DeckColors, DeckStyle } from "@rakazo/contracts/deck";
import type { Box, Side } from "./deck-shapes.js";
import type { DisplayFace } from "./deck-text.js";

const channels = (hex: string) => [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** One color laid over another, covering a share of it. */
function mix(over: string, under: string, share: number): string {
  const below = channels(under);
  return channels(over)
    .map((value, index) => Math.round(value * share + below[index]! * (1 - share)))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

/** How well one color reads on another, from 1 to 21, as web accessibility rules measure it. */
export function contrast(one: string, other: string): number {
  const [light, dark] = [one, other]
    .map((hex) => {
      const [red, green, blue] = channels(hex)
        .map((value) => value / 255)
        .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
    })
    .sort((a, b) => b - a);
  return (light! + 0.05) / (dark! + 0.05);
}
/** The least contrast at which text of any size reads well. */
export const READABLE = 4.5;

/** The colors of a look, worked out from the three a person can choose. */
export function palette({ background, text, accent }: DeckColors) {
  const best = [text, background, "FFFFFF", "000000"].reduce((best, color) =>
    contrast(color, accent) > contrast(best, accent) ? color : best,
  );
  return {
    background,
    ink: text,
    accent,
    /** The accent as type or a thin line on the background. */
    accentInk: contrast(accent, background) >= READABLE ? accent : text,
    onAccent: contrast(background, accent) >= READABLE ? background : best,
    panel: mix(accent, background, 0.08),
  };
}
export type Palette = ReturnType<typeof palette>;
type Ink = keyof Palette;

/** A slide of a large title and a supporting text. */
export type Poster = {
  ground: Ink;
  ink: Ink;
  /** The color of the first line, where it differs. */
  first?: Ink;
  /** Two lines stand at opposite edges. */
  apart?: boolean;
  x: number;
  w: number;
  h: number;
  /** The largest size. */
  size: number;
  /** The top of the title, for its number of lines and their height. */
  top: (lines: number, height: number) => number;
  /** The supporting text's box, under a title that ends at `bottom`. */
  text: { box: (bottom: number) => Box; sizes: number[]; bold?: boolean; align: "top" | "bottom" };
  rule?: Box;
};

/** What a slide shows below its title. */
export type BodyKind = "sparse" | "steps" | "compare" | "list" | "table";

type StepNumber = { x: number; w: number; size: number; side: Side; text: number };

export type Look = {
  palette: Palette;
  /** The empty edge left and right of ordinary slides. */
  margin: number;
  face: DisplayFace;
  side: Side;
  /** Line spacing of large text, as a share of its size. */
  leading: number;
  /** A title takes another line rather than go below this size. */
  comfortable: number;
  cover: Poster;
  closing: Poster;
  section: Poster;
  /** Sections show their number above the title. */
  numbered?: boolean;
  /** Size and color of an ordinary slide's title. */
  heads: Record<BodyKind, [size: number, ink: Ink]>;
  /** One figure under its label: the value's box starts at `x` and stands on `base`. */
  figure: {
    label: { size: number; base: number };
    value: { size: number; base: number; x: number; w: number; side: Side };
    /** The middle of a statement in place of the figure. */
    middle: number;
  };
  /** A picture with its caption in a band above or below. */
  photo: { above: boolean; ground: Ink; ink: Ink; size: number; x: number; w: number };
  /** Pictures beside a few points; each next one takes the next arrangement. */
  facing: {
    picture: Box;
    title: { x: number; w: number; top: number; size: number };
    points: { x: number; w: number; top: number; size: number };
  }[];
  /** The sizes of a few points. */
  sparse: number[][];
  /** The number before a step and where its text starts, from its column's edge. Without "few", a few steps stand side by side. */
  numbers: Partial<Record<"few", StepNumber>> & Record<"many", StepNumber>;
};

const cleanText = { box: () => ({ x: 52, y: 439, w: 856, h: 81 }), align: "top" as const };
const boldText = { bold: true, align: "bottom" as const };
const warmText = {
  box: (bottom: number) => {
    const y = Math.max(345, bottom + 16);
    return { x: 52, y, w: 856, h: 510 - y };
  },
  align: "top" as const,
};
const boldCover: Poster = {
  ...{ ground: "accent", ink: "onAccent", apart: true, x: 32, w: 896, h: 348, size: 144 },
  top: (lines) => (lines > 2 ? 56 : 48),
  text: {
    ...boldText,
    box: () => ({ x: 40, y: 405, w: 880, h: 88 }),
    sizes: [30, 24, 20, 18],
  },
};
const cleanClosing: Poster = {
  ...{ ground: "accent", ink: "onAccent", x: 48, w: 864, h: 330, size: 112 },
  top: () => 91,
  text: { ...cleanText, sizes: [32, 28, 24, 20, 18] },
};

export const LOOKS: Record<DeckStyle, Look> = {
  /** A report: a left edge for the question and an inset one for the evidence. */
  Clean: {
    palette: {
      ...palette({ background: "F6F8FC", text: "121927", accent: "163ED8" }),
      panel: "E6ECFA",
    },
    ...{ margin: 52, face: {}, side: "start", leading: 1, comfortable: 96 },
    sparse: [[44, 36, 32, 28, 24]],
    numbers: {
      few: { x: 0, w: 135, size: 44, side: "start", text: 154 },
      many: { x: 0, w: 62, size: 44, side: "start", text: 72 },
    },
    cover: {
      ...{ ground: "background", ink: "ink", first: "accentInk", x: 48, w: 864, h: 323, size: 130 },
      top: () => 68,
      text: { ...cleanText, sizes: [28, 24, 20, 18] },
      rule: { x: 52, y: 407, w: 856, h: 1.7 },
    },
    closing: cleanClosing,
    section: cleanClosing,
    numbered: true,
    heads: {
      sparse: [62, "accentInk"],
      steps: [50, "ink"],
      compare: [53, "ink"],
      list: [52, "accentInk"],
      table: [48, "ink"],
    },
    figure: {
      label: { size: 35, base: 81 },
      value: { size: 316, base: 425, x: 40, w: 880, side: "start" },
      middle: 300,
    },
    photo: { above: true, ground: "background", ink: "ink", size: 29, x: 52, w: 860 },
    facing: [
      {
        picture: { x: 456, y: 38, w: 452, h: 464 },
        title: { x: 52, w: 370, top: 76, size: 52 },
        points: { x: 52, w: 370, top: 332, size: 28 },
      },
    ],
  },
  /** A poster: heavy type at two opposing edges. */
  Bold: {
    palette: {
      ...palette({ background: "19181C", text: "FFFCF4", accent: "F6FF62" }),
      panel: "302F2F",
    },
    ...{ margin: 40, face: { bold: true }, side: "start", leading: 1.05, comfortable: 110 },
    sparse: [[54, 44, 36, 32, 28, 24]],
    numbers: {
      many: { x: 0, w: 72, size: 52, side: "start", text: 82 },
    },
    cover: boldCover,
    closing: {
      ...boldCover,
      size: 140,
      text: { ...boldCover.text, sizes: [34, 30, 24, 20, 18] },
    },
    section: {
      ...{ ground: "background", ink: "accentInk", x: 36, w: 888, h: 320, size: 158 },
      top: (_, height) => 224 - height / 2,
      text: {
        ...boldText,
        box: () => ({ x: 38, y: 423, w: 884, h: 92 }),
        align: "top",
        sizes: [36, 30, 24, 20, 18],
      },
    },
    heads: {
      sparse: [64, "accentInk"],
      steps: [63, "ink"],
      compare: [64, "accentInk"],
      list: [64, "accentInk"],
      table: [52, "accentInk"],
    },
    figure: {
      label: { size: 41, base: 83 },
      value: { size: 346, base: 458, x: 25, w: 910, side: "end" },
      middle: 310,
    },
    photo: { above: false, ground: "accent", ink: "onAccent", size: 33, x: 36, w: 888 },
    facing: [
      {
        picture: { x: 0, y: 0, w: 576, h: 540 },
        title: { x: 608, w: 312, top: 75, size: 62 },
        points: { x: 608, w: 320, top: 332, size: 30 },
      },
    ],
  },
  /** A journal: centered italics, with pictures that change sides. */
  Warm: {
    palette: {
      ...palette({ background: "FFF1DE", text: "35221E", accent: "85263B" }),
      panel: "F5DFD0",
    },
    ...{ margin: 52, face: { serif: true }, side: "center", leading: 1.08, comfortable: 64 },
    sparse: [[44, 36, 32, 28, 24]],
    numbers: {
      few: { x: 122, w: 114, size: 57, side: "end", text: 278 },
      many: { x: 0, w: 78, size: 50, side: "end", text: 92 },
    },
    cover: {
      ...{ ground: "background", ink: "accentInk", x: 16, w: 928, h: 310, size: 132 },
      top: (lines, height) => (lines > 1 ? 226 : 243) - height / 2,
      text: { ...warmText, sizes: [24, 20, 18] },
    },
    closing: {
      ...{ ground: "accent", ink: "onAccent", x: 16, w: 928, h: 310, size: 98 },
      top: (lines, height) => (lines > 1 ? 226 : 247) - height / 2,
      text: { ...warmText, sizes: [29, 24, 20, 18] },
    },
    section: {
      ...{ ground: "accent", ink: "onAccent", x: 32, w: 896, h: 310, size: 159 },
      top: (_, height) => 316 - height / 2,
      text: {
        box: () => ({ x: 52, y: 60, w: 856, h: 100 }),
        sizes: [27, 24, 20, 18],
        align: "bottom",
      },
    },
    heads: {
      sparse: [74, "accentInk"],
      steps: [68, "accentInk"],
      compare: [74, "accentInk"],
      list: [74, "accentInk"],
      table: [55, "accentInk"],
    },
    figure: {
      label: { size: 34, base: 427 },
      value: { size: 290, base: 316, x: 32, w: 896, side: "center" },
      middle: 235,
    },
    photo: { above: false, ground: "background", ink: "accentInk", size: 34, x: 32, w: 896 },
    facing: [
      {
        picture: { x: 0, y: 0, w: 504, h: 540 },
        title: { x: 548, w: 380, top: 95, size: 94 },
        points: { x: 552, w: 330, top: 278, size: 32 },
      },
      {
        picture: { x: 481, y: 37, w: 372, h: 465 },
        title: { x: 61, w: 400, top: 110, size: 70 },
        points: { x: 64, w: 400, top: 323, size: 28 },
      },
    ],
  },
};
