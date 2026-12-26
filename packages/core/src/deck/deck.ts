import type { Deck } from "@rakazo/contracts/deck";
import { DECK_MAX_ROWS } from "@rakazo/contracts/deck";
import {
  columnsOf,
  halfBoxes,
  hasWideWord,
  LIST_SIZES,
  partOf,
  placeBodies,
  placeLabels,
  wideBox,
} from "./deck-body.js";
import type { Look, Palette } from "./deck-look.js";
import { contrast, LOOKS, palette, READABLE } from "./deck-look.js";
import {
  displayLine,
  facingPage,
  figurePage,
  numberedSection,
  photoPage,
  posterPage,
} from "./deck-page.js";
import type { Box, DeckShape, PlacedSlide } from "./deck-shapes.js";
import { mirror, SLIDE } from "./deck-shapes.js";
import { fitText } from "./deck-text.js";

export type { PlacedSlide } from "./deck-shapes.js";

type Slide = Deck["slides"][number];
type Page = Omit<PlacedSlide, "rtl">;

/** Whether most letters are Hebrew or Arabic; undefined for text without letters. */
function mostlyFromRight(text: string): boolean | undefined {
  const letters = text.match(/\p{L}/gu) ?? [];
  const fromRight = letters.filter((letter) =>
    /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(letter),
  );
  return letters.length ? fromRight.length > letters.length / 2 : undefined;
}

/** A slide runs from the right when its title or its whole text mostly does. */
function readsFromRight(slide: Slide): boolean | undefined {
  const others = [
    "text" in slide ? (slide.text ?? "") : [],
    "bullets" in slide ? (slide.bullets ?? []) : [],
    "right" in slide ? (slide.right ?? []) : [],
    "headings" in slide ? (slide.headings ?? []) : [],
    "rows" in slide ? slide.rows.flat() : [],
  ].flat();
  return mostlyFromRight(slide.title) || mostlyFromRight(slide.title + others.join(""));
}

const TITLE_BOX = { y: 36, h: 84, sizes: [36, 32, 28, 24] };
/** Where a long title and its text go on a slide of their own. */
const POSTER_TITLE = { box: { x: 80, y: 150, w: 660, h: 170 }, sizes: [50, 42, 36] };
const POSTER_TEXT = { box: { x: 80, y: 340, w: 660, h: 92 }, sizes: [32, 28, 24, 20, 18] };
/** The part number of a table beside its title. */
const PART = { w: 150, size: 24, base: 84 };
const TOO_WIDE =
  "one word is wider than its box, so shorten it; for a web address, name the site here and put the address in the notes";

/**
 * Puts each slide's words and pictures where they never overlap. The same placement draws the
 * samples and writes the file. Each slide takes the first arrangement of its look that its text
 * fits; a text that does not fit the last one either is a problem, not a shape.
 */
export function placeDeck({ style, colors: chosen, slides }: Deck): {
  slides: PlacedSlide[];
  problems: string[];
} {
  const look = LOOKS[style];
  const colors = chosen ? palette(chosen) : look.palette;
  const problems: string[] = [];
  if (
    Math.min(contrast(colors.ink, colors.background), contrast(colors.ink, colors.panel)) < READABLE
  )
    problems.push("The text color is too close to the background: choose a darker or lighter one.");
  const pages = slides.map((_, index) => ownPage(slides, index, look, colors));
  const bodies = placeBodies(
    slides.filter((_, index) => !pages[index]),
    look,
    colors,
  );
  let rtl = false;
  const placed = slides.map((slide, index): PlacedSlide => {
    const page =
      pages[index] ??
      ordinaryPage(slides, index, bodies.shift()!, look, colors, (part, advice) =>
        problems.push(`Slide ${index + 1}: the ${part} does not fit; ${advice}.`),
      );
    // A slide without letters runs like the one before it.
    rtl = readsFromRight(slide) ?? rtl;
    return { ...page, rtl, shapes: rtl ? page.shapes.map(mirror) : page.shapes };
  });
  return { slides: placed, problems };
}

/** The page of a slide with an arrangement of its own, when its text is short enough for it. */
function ownPage(slides: Slide[], index: number, look: Look, colors: Palette): Page | undefined {
  const slide = slides[index]!;
  const before = slides.slice(0, index);
  switch (slide.layout) {
    case "title":
      return posterPage(slide, index ? look.closing : look.cover, look, colors);
    case "section": {
      const number = before.filter(({ layout }) => layout === "section").length + 1;
      return (
        (look.numbered && numberedSection(slide, number, look, colors)) ||
        posterPage(slide, look.section, look, colors)
      );
    }
    case "picture": {
      const beside = (other: Slide) => other.layout === "picture" && other.bullets !== undefined;
      return slide.bullets
        ? facingPage(slide, slide.bullets, before.filter(beside).length, look, colors)
        : photoPage(slide, look, colors);
    }
    case "bullets":
      return slide.bullets.length === 1 && !slide.right && !slide.ordered
        ? figurePage(slide, look, colors)
        : undefined;
    case "table":
      return undefined;
  }
}

/** A title above a body, or plain boxes for a long text. What does not fit here is a problem. */
function ordinaryPage(
  slides: Slide[],
  index: number,
  body: ReturnType<typeof placeBodies>[number],
  look: Look,
  colors: Palette,
  problem: (part: string, advice: string) => void,
): Page {
  const slide = slides[index]!;
  const shapes: DeckShape[] = [];
  const text = (
    part: string,
    box: Box,
    texts: string[],
    sizes: number[],
    options: Pick<
      Extract<DeckShape, { kind: "text" }>,
      "bold" | "color" | "side" | "align" | "marks"
    >,
    advice = "shorten it or continue on another slide",
  ) => {
    // Some letters are narrower in bold.
    const fits = [options.bold ?? false, true, false].map((bold) => ({
      bold,
      fit: fitText(texts, box, sizes, { ...options, bold }),
    }));
    const { bold, fit } = fits.find(({ fit }) => !("most" in fit)) ?? fits[0]!;
    if (!("most" in fit)) {
      shapes.push({ kind: "text", ...box, ...fit, ...options, bold });
      return;
    }
    problem(
      part,
      fit.whole === texts.length
        ? TOO_WIDE
        : `${
            fit.whole
              ? `only the first ${fit.whole} of its ${texts.length} bullets fit`
              : `it takes ${fit.lines} lines and ${fit.most} fit`
          }, counting every wrapped line, so ${advice}`,
    );
  };
  const { bold } = look.face;

  if (slide.layout === "title" || slide.layout === "section") {
    const { ground, ink } =
      slide.layout === "section" ? look.section : index ? look.closing : look.cover;
    const at = (box: Box) => (look.side === "center" ? { ...box, x: (SLIDE.w - box.w) / 2 } : box);
    const { side } = look;
    text("title", at(POSTER_TITLE.box), [slide.title], POSTER_TITLE.sizes, {
      ...{ bold, side, color: colors[ink], align: "bottom" },
    });
    if (slide.text)
      text("text", at(POSTER_TEXT.box), [slide.text], POSTER_TEXT.sizes, {
        ...{ side, color: colors[ground === "accent" ? "onAccent" : "ink"], align: "top" },
      });
    return { background: colors[ground], shapes };
  }

  const [size, ink] = look.heads[body.kind];
  const head = { ...look.face, color: colors[ink], side: look.side };
  const { x, w } = wideBox(look);
  const { part, parts } = partOf(slides, index);
  const title = (reserved: number) => {
    // A centered title keeps the same distance on both sides.
    const both = look.side === "center" ? 2 : 1;
    const at = { x: x + reserved * (both - 1), w: w - reserved * both };
    const sizes = [size, 48, 42, 36].filter((other) => other <= size);
    return displayLine(
      slide.title,
      { ...at, sizes, base: (size) => Math.min(36 + size, 102) },
      look,
      head,
    );
  };
  const beside = parts > 1 ? title(PART.w) : undefined;
  const line = beside ?? title(0);
  if (line) shapes.push(line);
  else
    text("title", { ...TITLE_BOX, x, w }, [slide.title], TITLE_BOX.sizes, {
      ...head,
      align: "middle",
    });
  if (beside) {
    const place = { x: x + w - PART.w, w: PART.w, sizes: [PART.size], base: () => PART.base };
    const number = { color: colors.accentInk, side: "end" as const };
    shapes.push(displayLine(`${part} / ${parts}`, place, look, number)!);
  }
  if (body.shapes) shapes.push(...body.shapes);
  else if (slide.layout === "table")
    problem(
      "table",
      hasWideWord(slide.rows, look)
        ? TOO_WIDE
        : `${DECK_MAX_ROWS} rows fit, header included, if every cell takes one line, so shorten its cells, use fewer columns or continue on another slide`,
    );
  else {
    if ("headings" in slide && slide.headings) {
      const heads = placeLabels(slide.headings, look, colors);
      if (heads) shapes.push(...heads);
      else problem("headings", "shorten them, or name the two sides in the title");
    }
    for (const { part, box, bullets, marks, advice } of columnsOf(slide, look))
      text(
        part,
        box,
        bullets,
        LIST_SIZES.at(-1)!.slice(-1),
        { color: colors.ink, side: "start", align: "top", marks },
        advice,
      );
  }
  if (slide.layout === "picture") {
    const box = slide.bullets ? halfBoxes(look)[1] : wideBox(look);
    shapes.push({ kind: "picture", ...box, name: slide.picture });
  }
  return { background: colors.background, shapes };
}
