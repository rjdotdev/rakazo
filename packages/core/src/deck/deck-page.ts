import type { Deck } from "@rakazo/contracts/deck";
import type { Look, Palette, Poster } from "./deck-look.js";
import type { Box, DeckShape, Side, TextShape } from "./deck-shapes.js";
import { SLIDE } from "./deck-shapes.js";
import type { DisplayFace } from "./deck-text.js";
import { fitDisplay, fitText, isFigure } from "./deck-text.js";

/** The baseline of a line, as a share of its height: where PowerPoint puts it at exact spacing. */
export const BASELINE = 0.8;
/** The page of a picture that has it to itself, but for its caption. */
const PHOTO_H = 456;
const SECTION_NUMBER = { x: 45, w: 365, size: 219, base: 239 };
const SECTION_TITLE = { x: 50, w: 860, sizes: [72, 68, 64], base: 414 };
const SECTION_TEXT = { x: 53, y: 456, w: 854, h: 34 };

type Page = { background: string; shapes: DeckShape[] };
type Slide<Layout extends Deck["slides"][number]["layout"]> = Extract<
  Deck["slides"][number],
  { layout: Layout }
>;
type Display = NonNullable<ReturnType<typeof fitDisplay>>;

export const steps = (from: number, to: number) =>
  Array.from({ length: Math.max(0, Math.floor((from - to) / 2) + 1) }, (_, at) => from - at * 2);

/** Text whose lines are part of the design. */
export function displayText(
  text: string,
  { lines, ...fit }: Display,
  at: { x: number; w: number; y: number },
  look: DisplayFace & { color: string; side: Side },
  /** What sets one line apart; the lines are then paragraphs. */
  own?: (line: number) => { color?: string; side?: Side },
): TextShape {
  const paragraphs = own
    ? lines.map((line, index) => ({ text: line, lines: [line], ...own(index) }))
    : [{ text, lines }];
  const h = lines.length * fit.pitch;
  return {
    kind: "text",
    ...at,
    h,
    ...look,
    ...fit,
    paragraphs,
    gap: 0,
    align: "top",
    broken: true,
  };
}

/** One line that stands on `base`, as large as it fits. */
export function displayLine(
  text: string,
  { x, w, sizes, base }: { x: number; w: number; sizes: number[]; base: (size: number) => number },
  { leading }: Look,
  look: DisplayFace & { color: string; side: Side },
): TextShape | undefined {
  for (const size of sizes) {
    const fit = fitDisplay(text, { w, h: SLIDE.h }, [[size]], { ...look, leading, most: 1 });
    const y = fit ? base(size) - BASELINE * fit.pitch : 0;
    if (fit && y >= 0 && y + fit.pitch <= SLIDE.h) return displayText(text, fit, { x, w, y }, look);
  }
  return undefined;
}

/** Text that wraps by itself, or undefined when it does not fit. */
export function plainText(
  texts: string[],
  box: Box,
  sizes: number[],
  look: Pick<TextShape, "bold" | "color" | "side" | "align" | "marks">,
): TextShape | undefined {
  const fit = fitText(texts, box, sizes, look);
  return "most" in fit ? undefined : { kind: "text", ...box, ...fit, ...look };
}

/** A large title with its text, for the first slide, a new section or the end. */
export function posterPage(
  { title, text }: { title: string; text?: string },
  poster: Poster,
  look: Look,
  colors: Palette,
): Page | undefined {
  const { x, w, size } = poster;
  const sizes = [
    steps(size, look.comfortable),
    steps(look.comfortable - 2, 64),
    [56, 50],
    [42, 36],
  ];
  const fit = fitDisplay(
    title,
    poster,
    sizes,
    look.face && { ...look.face, leading: look.leading },
  );
  if (!fit) return undefined;
  const height = fit.lines.length * fit.pitch;
  const y = text ? poster.top(fit.lines.length, height) : (SLIDE.h - height) / 2;
  const { first, apart } = poster;
  const shapes: (DeckShape | undefined)[] = [
    displayText(
      title,
      fit,
      { x, w, y },
      { ...look.face, color: colors[poster.ink], side: look.side },
      first || (apart && fit.lines.length === 2)
        ? (line) =>
            line === 0 ? (first ? { color: colors[first] } : {}) : apart ? { side: "end" } : {}
        : undefined,
    ),
  ];
  if (text) {
    const { box, sizes, bold = false, align } = poster.text;
    const color = colors[poster.ground === "accent" ? "onAccent" : "ink"];
    if (poster.rule) shapes.push({ kind: "rect", ...poster.rule, color: colors.ink });
    shapes.push(plainText([text], box(y + height), sizes, { bold, color, align, side: look.side }));
  }
  return complete(colors[poster.ground], shapes);
}

/** A section under its number. */
export function numberedSection(
  { title, text }: Slide<"section">,
  number: number,
  look: Look,
  colors: Palette,
): Page | undefined {
  const ink = { color: colors.onAccent, side: "start" as const };
  const count = String(number).padStart(2, "0");
  const { size, base, ...place } = SECTION_NUMBER;
  return complete(colors.accent, [
    displayLine(title, { ...SECTION_TITLE, base: () => SECTION_TITLE.base }, look, ink),
    displayLine(count, { ...place, sizes: [size], base: () => base }, look, ink),
    ...(text ? [plainText([text], SECTION_TEXT, [26, 24], { ...ink, align: "top" })] : []),
  ]);
}

/** A single point under its label: a figure as large as the slide, or a statement. */
export function figurePage(
  { title, bullets }: Slide<"bullets">,
  look: Look,
  colors: Palette,
): Page | undefined {
  const [point] = bullets;
  const { label, value, middle } = look.figure;
  const { x, w, base } = value;
  const ink = { ...look.face, color: colors.accentInk };
  const statement = () => {
    const box = { x: look.margin, w: SLIDE.w - 2 * look.margin, h: 300 };
    const face = { ...look.face, leading: look.leading };
    const fit = fitDisplay(point!, box, [steps(104, 80), steps(78, 56)], face);
    const y = fit && middle - (fit.lines.length * fit.pitch) / 2;
    return fit && displayText(point!, fit, { ...box, y: y! }, { ...ink, side: look.side });
  };
  return complete(colors.background, [
    displayLine(
      title,
      {
        ...{ x: look.margin, w: SLIDE.w - 2 * look.margin },
        ...{ sizes: steps(label.size, 28), base: () => label.base },
      },
      look,
      { bold: look.face.bold, color: colors.ink, side: look.side },
    ),
    isFigure(point!)
      ? displayLine(point!, { x, w, sizes: steps(value.size, 64), base: () => base }, look, {
          ...ink,
          side: value.side,
        })
      : statement(),
  ]);
}

/** A picture with nothing but its caption. */
export function photoPage(
  { title, picture }: Slide<"picture">,
  look: Look,
  colors: Palette,
): Page | undefined {
  const { above, ground, ink, size, x, w } = look.photo;
  for (const [most, band] of [
    [1, SLIDE.h - PHOTO_H],
    [2, 108],
  ] as const) {
    const sizes = [steps(most === 1 ? size : 28, 24)];
    const fit = fitDisplay(title, { w, h: band }, sizes, { ...look.face, leading: 1.25, most });
    if (!fit) continue;
    const y = (above ? 0 : SLIDE.h - band) + (band - fit.lines.length * fit.pitch) / 2;
    const color = colors[ink];
    return complete(colors[ground], [
      displayText(title, fit, { x, w, y }, { ...look.face, color, side: look.side }),
      { kind: "picture", x: 0, y: above ? band : 0, w: SLIDE.w, h: SLIDE.h - band, name: picture },
    ]);
  }
  return undefined;
}

/** A picture beside a short title and a few points. `turn` counts the pictures before it. */
export function facingPage(
  slide: Slide<"picture">,
  points: string[],
  turn: number,
  look: Look,
  colors: Palette,
): Page | undefined {
  const { picture, title, points: copy } = look.facing[turn % look.facing.length]!;
  const face = { ...look.face, leading: Math.max(look.leading, 1.05) };
  const fit = fitDisplay(
    slide.title,
    { ...title, h: 215 },
    [steps(title.size, 46), [42, 36]],
    face,
  );
  if (!fit) return undefined;
  const y = Math.max(copy.top, title.top + fit.lines.length * fit.pitch + 16);
  const box = { x: copy.x, y, w: copy.w, h: 500 - y };
  const text = plainText(points, box, steps(copy.size, 24), {
    ...{ color: colors.ink, side: "start", align: "top" },
  });
  const color = colors[look.face.serif || look.face.bold ? "accentInk" : "ink"];
  return complete(colors.background, [
    displayText(
      slide.title,
      fit,
      { x: title.x, w: title.w, y: title.top },
      { ...look.face, color, side: "start" },
    ),
    text && { ...text, gap: Math.min(text.gap, Math.round(text.size * 0.5)) },
    { kind: "picture", ...picture, name: slide.picture },
  ]);
}

/** The page, unless a part of it does not fit. */
function complete(background: string, parts: (DeckShape | undefined)[]): Page | undefined {
  const shapes = parts.filter((part) => part !== undefined);
  return shapes.length === parts.length ? { background, shapes } : undefined;
}
