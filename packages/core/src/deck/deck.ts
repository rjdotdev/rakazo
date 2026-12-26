import type { Deck, DeckColors, DeckStyle } from "@rakazo/contracts/deck";
import { DECK_MAX_ROWS } from "@rakazo/contracts/deck";
import { CHECKED_WIDTH, fitText, lineHeight, wrapText } from "./deck-text.js";

/** Slide sizes and positions are in points. */
export const SLIDE = { w: 960, h: 540 };
type Box = { x: number; y: number; w: number; h: number };
type Cell = { text: string; lines: string[]; bold: boolean; color: string; fill: string };
type TableShape = {
  kind: "table";
  size: number;
  colW: number[];
  rows: { h: number; cells: Cell[] }[];
} & Box;
type TextShape = {
  kind: "text";
  paragraphs: { text: string; lines: string[] }[];
  bulleted: boolean;
  size: number;
  gap: number;
  bold: boolean;
  color: string;
  align: "top" | "middle" | "bottom";
} & Box;
export type DeckShape =
  | ({ kind: "rect"; color: string } & Box)
  | ({ kind: "picture"; name: string } & Box)
  | TableShape
  | TextShape;
export type PlacedSlide = { background: string; rtl: boolean; shapes: DeckShape[] };

/** Whether most letters are Hebrew or Arabic; undefined for text without letters. */
function mostlyFromRight(text: string): boolean | undefined {
  const letters = text.match(/\p{L}/gu) ?? [];
  const fromRight = letters.filter((letter) =>
    /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(letter),
  );
  return letters.length ? fromRight.length > letters.length / 2 : undefined;
}

/** A slide runs from the right when its title or its whole text mostly does. */
function readsFromRight(shapes: DeckShape[]): boolean | undefined {
  const [title = "", ...others] = shapes
    .flatMap((shape) => {
      if (shape.kind === "text") return shape.paragraphs;
      return shape.kind === "table" ? shape.rows.flatMap((row) => row.cells) : [];
    })
    .map((part) => part.text);
  return mostlyFromRight(title) || mostlyFromRight(title + others.join(""));
}

/** The library cannot reverse a table's columns, so its cells are given in reverse order. */
function mirror(shape: DeckShape): DeckShape {
  const x = SLIDE.w - shape.x - shape.w;
  if (shape.kind !== "table") return { ...shape, x };
  const rows = shape.rows.map((row) => ({ ...row, cells: row.cells.toReversed() }));
  return { ...shape, x, rows, colW: shape.colW.toReversed() };
}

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
function contrast(one: string, other: string): number {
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
const READABLE = 4.5;

/** The colors of a look, worked out from the three a person can choose. */
function palette({ background, text, accent }: DeckColors) {
  const panel = mix(accent, background, 0.08);
  const softer = (ink: string, ...grounds: string[]) => {
    const muted = mix(ink, grounds[0]!, 0.78);
    return grounds.every((ground) => contrast(muted, ground) >= READABLE) ? muted : ink;
  };
  const onAccent = [text, background, "FFFFFF", "000000"].reduce((best, color) =>
    contrast(color, accent) > contrast(best, accent) ? color : best,
  );
  return {
    background,
    ink: text,
    muted: softer(text, background, panel),
    accent,
    panel,
    onAccent,
    onAccentMuted: softer(onAccent, accent),
    shade: mix("000000", accent, 0.2),
  };
}
type Palette = ReturnType<typeof palette>;
type Ink = keyof Palette;

type Look = {
  palette: Palette;
  cover: { background: Ink; ink: Ink; muted: Ink; shapes: (Box & { color: Ink })[] };
  mark: Box;
};
const LOOKS: Record<DeckStyle, Look> = {
  Clean: {
    palette: {
      ...palette({ background: "FFFFFF", text: "1B2430", accent: "1F5FD0" }),
      muted: "4A5666",
      panel: "EEF3FB",
    },
    cover: {
      background: "background",
      ink: "ink",
      muted: "muted",
      shapes: [{ x: 0, y: 0, w: 28, h: 540, color: "accent" }],
    },
    mark: { x: 0, y: 48, w: 10, h: 60 },
  },
  Bold: {
    palette: {
      ...palette({ background: "141B34", text: "FFFFFF", accent: "FFB23E" }),
      muted: "C9D1EA",
      panel: "232D52",
      onAccent: "141B34",
      onAccentMuted: "2B3152",
    },
    cover: {
      background: "accent",
      ink: "onAccent",
      muted: "onAccentMuted",
      shapes: [{ x: 0, y: 440, w: 960, h: 100, color: "background" }],
    },
    mark: { x: 0, y: 0, w: 960, h: 14 },
  },
  Warm: {
    palette: {
      ...palette({ background: "FBF5EC", text: "3A2A20", accent: "B4492D" }),
      muted: "6A5546",
      panel: "F1E4D2",
      onAccentMuted: "FBE6DB",
      shade: "8F3620",
    },
    cover: {
      background: "accent",
      ink: "onAccent",
      muted: "onAccentMuted",
      shapes: [{ x: 760, y: 0, w: 200, h: 540, color: "shade" }],
    },
    mark: { x: 930, y: 0, w: 30, h: 540 },
  },
};

const TITLE_BOX: Box = { x: 60, y: 36, w: 840, h: 84 };
const BODY_BOX: Box = { x: 60, y: 144, w: 840, h: 348 };
const LEFT_BOX: Box = { ...BODY_BOX, w: 405 };
const RIGHT_BOX: Box = { ...BODY_BOX, x: 495, w: 405 };
/** For little, normal and much text. */
const BODY_SIZES = [
  [28, 26, 24],
  [22, 20],
  [18, 16],
];
const TABLE_SIZES = [
  [24, 22, 20, 18, 16],
  [14, 12],
];
/** The most a row grows when its table leaves space. */
const ROW_SPARE = 24;
/** Little text fills the slide as panels, each with a bar at its starting edge. */
const PANEL = { rows: 4, gap: 16, bar: 6, margin: { x: 28, y: 10 }, sizes: [36, 32, 28, 24] };
export const CELL_MARGIN = { x: 8, y: 5 };
const rowHeight = (lines: number, size: number) => lines * lineHeight(size) + 2 * CELL_MARGIN.y;

/**
 * Puts each slide's words and pictures in fixed boxes that never overlap. The same placement
 * draws the samples and writes the file. A text too long for its box is a problem, not a shape.
 */
export function placeDeck({ style, colors: chosen, slides }: Deck): {
  slides: PlacedSlide[];
  problems: string[];
} {
  const { cover, mark, palette: own } = LOOKS[style];
  const colors = chosen ? palette(chosen) : own;
  const problems: string[] = [];
  if (
    Math.min(contrast(colors.ink, colors.background), contrast(colors.ink, colors.panel)) < READABLE
  )
    problems.push("The text color is too close to the background: choose a darker or lighter one.");
  const panels: TextShape[] = [];
  const placed = slides.map((slide, index) => {
    const shapes: DeckShape[] = [];
    const problem = (part: string, advice: string) =>
      problems.push(`Slide ${index + 1}: the ${part} does not fit; ${advice}.`);
    const text = (
      part: string,
      box: Box,
      texts: string[],
      sizes: number[],
      options: {
        bold?: boolean;
        color: string;
        align?: "top" | "middle" | "bottom";
        bulleted?: boolean;
        advice?: string;
      },
    ) => {
      const { bold = false, bulleted = false, align = "top", color } = options;
      const { advice = "shorten it or continue on another slide" } = options;
      const fit = fitText(texts, box, sizes, { bold, bulleted });
      if ("most" in fit) {
        problem(
          part,
          fit.whole === texts.length
            ? "one word is wider than its box, so shorten that word"
            : `${
                fit.whole
                  ? `only the first ${fit.whole} of its ${texts.length} bullets fit`
                  : `it takes ${fit.lines} lines and ${fit.most} fit`
              }, counting every wrapped line, so ${advice}`,
        );
        return;
      }
      shapes.push({ kind: "text", ...box, ...fit, bold, bulleted, align, color });
    };

    if (slide.layout === "title" || slide.layout === "section") {
      const plain = slide.layout === "section";
      const inks = plain ? ({ ink: "ink", muted: "muted" } as const) : cover;
      shapes.push(
        ...(plain
          ? [{ kind: "rect" as const, x: 80, y: 334, w: 72, h: 8, color: colors.accent }]
          : cover.shapes.map((shape) => ({
              kind: "rect" as const,
              ...shape,
              color: colors[shape.color],
            }))),
      );
      text("title", { x: 80, y: 150, w: 660, h: 170 }, [slide.title], [50, 42, 36], {
        bold: true,
        color: colors[inks.ink],
        align: "bottom",
      });
      if (slide.text) {
        const box = { x: 80, y: plain ? 360 : 332, w: 660, h: 92 };
        text("text", box, [slide.text], [32, 28, 24, 20, 18], { color: colors[inks.muted] });
      }
      return { background: plain ? colors.panel : colors[cover.background], shapes };
    }

    shapes.push({ kind: "rect", ...mark, color: colors.accent });
    text("title", TITLE_BOX, [slide.title], [36, 32, 28, 24], {
      bold: true,
      color: colors.ink,
      align: "middle",
    });
    if (slide.layout === "table") {
      const table = placeTable(slide.rows, colors, TABLE_SIZES.flat());
      if (table) shapes.push(table);
      else
        problem(
          "table",
          `${DECK_MAX_ROWS} rows fit, header included, if every cell takes one line, so shorten its cells, use fewer columns or continue on another slide`,
        );
      return { background: colors.background, shapes };
    }

    const lists = columnsOf(slide);
    const filled = placePanels(lists, colors);
    if (filled) {
      panels.push(...filled.texts);
      shapes.push(...filled.boxes, ...filled.texts);
    } else
      for (const { part, box, bullets, advice } of lists)
        text(part, box, bullets, BODY_SIZES.flat(), { color: colors.ink, bulleted: true, advice });
    if (slide.layout === "picture") {
      const box = slide.bullets ? RIGHT_BOX : BODY_BOX;
      shapes.push({ kind: "picture", ...box, name: slide.picture });
    }
    return { background: colors.background, shapes };
  });
  const size = Math.min(...panels.map((panel) => panel.size));
  for (const panel of panels)
    Object.assign(panel, fitText(wholeTexts(panel), panel, [size], panel));
  evenOutBullets(placed.map(({ shapes }) => shapes));
  evenOutTables(
    placed.flatMap(({ shapes }) => shapes),
    colors,
  );
  let rtl = false;
  return {
    slides: placed.map(({ background, shapes }) => {
      // A slide without letters runs like the one before it.
      rtl = readsFromRight(shapes) ?? rtl;
      return { background, rtl, shapes: rtl ? shapes.map(mirror) : shapes };
    }),
    problems,
  };
}

type List = { part: string; box: Box; bullets: string[]; advice?: string };

/** The bullet lists of a slide, each with the column it goes in. */
function columnsOf(
  slide: Extract<Deck["slides"][number], { layout: "bullets" | "picture" }>,
): List[] {
  if (slide.layout === "picture")
    return slide.bullets ? [{ part: "bullet list", box: LEFT_BOX, bullets: slide.bullets }] : [];
  if (slide.right)
    return [
      { part: "left column", box: LEFT_BOX, bullets: slide.bullets },
      { part: "right column", box: RIGHT_BOX, bullets: slide.right },
    ];
  const advice = "shorten it, move some to right (a second column) or continue on another slide";
  return [{ part: "bullet list", box: BODY_BOX, bullets: slide.bullets, advice }];
}

/** A few short bullets as panels that fill their columns; undefined when they do not fit so. */
function placePanels(
  lists: List[],
  colors: Palette,
): { boxes: DeckShape[]; texts: TextShape[] } | undefined {
  const rows = Math.max(1, ...lists.map(({ bullets }) => bullets.length));
  if (rows > PANEL.rows) return undefined;
  const h = Math.floor((BODY_BOX.h - PANEL.gap * (rows - 1)) / rows);
  const cells = lists.flatMap(({ box, bullets }) =>
    bullets.map((text, row) => ({ text, box: { ...box, y: box.y + row * (h + PANEL.gap), h } })),
  );
  const { x, y } = PANEL.margin;
  for (const size of PANEL.sizes) {
    const texts = cells.flatMap(({ text, box }): TextShape[] => {
      const inside = { x: box.x + x, y: box.y + y, w: box.w - 2 * x, h: box.h - 2 * y };
      const fit = fitText([text], inside, [size], {});
      if ("most" in fit) return [];
      const look = { bold: false, bulleted: false, align: "middle" as const, color: colors.ink };
      return [{ kind: "text", ...inside, ...fit, ...look }];
    });
    if (texts.length < cells.length) continue;
    const boxes = cells.flatMap(({ box }): DeckShape[] => [
      { kind: "rect", ...box, color: colors.panel },
      { kind: "rect", ...box, w: PANEL.bar, color: colors.accent },
    ]);
    return { boxes, texts };
  }
  return undefined;
}

const wholeTexts = (shape: TextShape) => shape.paragraphs.map(({ text }) => text);

/**
 * Slides with about as much text share one size, so it does not change from slide to slide.
 * Columns side by side keep their bullets level.
 */
function evenOutBullets(slides: DeckShape[][]) {
  const lists = slides
    .map((shapes) =>
      shapes.flatMap((shape) => (shape.kind === "text" && shape.bulleted ? [shape] : [])),
    )
    .filter((columns) => columns.length);
  const smallest = (columns: { size: number }[]) => Math.min(...columns.map(({ size }) => size));
  for (const sizes of BODY_SIZES) {
    const alike = lists.filter((columns) => sizes.includes(smallest(columns)));
    const size = Math.min(...alike.map(smallest));
    for (const columns of alike) {
      for (const column of columns)
        Object.assign(column, fitText(wholeTexts(column), column, [size], column));
      const gap = Math.min(...columns.map((column) => column.gap));
      for (const column of columns) column.gap = gap;
    }
  }
}

/**
 * Tables with the same header are one table over several slides, so they share their column widths
 * and size. Others with about as much text share a size too. Rows grow into space left over.
 */
function evenOutTables(shapes: DeckShape[], colors: Palette) {
  const tables = shapes.flatMap((shape) =>
    shape.kind === "table"
      ? [{ shape, rows: shape.rows.map(({ cells }) => cells.map(({ text }) => text)) }]
      : [],
  );
  const share = (alike: typeof tables, sizes: number[], widths?: number[]) => {
    const placed = sizes
      .map((size) =>
        alike.map(({ shape, rows }) => placeTable(rows, colors, [size], widths ?? shape.colW)),
      )
      .find((all) => all.every(Boolean));
    if (placed)
      for (const [index, { shape }] of alike.entries()) Object.assign(shape, placed[index]);
  };
  const headerOf = ({ rows }: (typeof tables)[number]) => JSON.stringify(rows[0]);
  for (const header of new Set(tables.map(headerOf))) {
    const parts = tables.filter((table) => headerOf(table) === header);
    share(parts, TABLE_SIZES.flat(), columnWidths(parts.flatMap(({ rows }) => rows)));
  }
  for (const sizes of TABLE_SIZES)
    share(
      tables.filter(({ shape }) => sizes.includes(shape.size)),
      sizes,
    );
  for (const { shape } of tables) {
    const spare = Math.min(ROW_SPARE, Math.floor((BODY_BOX.h - shape.h) / shape.rows.length));
    for (const row of shape.rows) row.h += spare;
    shape.h += spare * shape.rows.length;
  }
}

/** Where a picture sits in its box: whole and centered. */
export function pictureInBox(box: Box, picture: { width: number; height: number }): Box {
  const scale = Math.min(box.w / picture.width, box.h / picture.height);
  const w = picture.width * scale;
  const h = picture.height * scale;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/** Each column gets at least half an equal share, and the rest by its longest cell. */
function columnWidths(rows: string[][]): number[] {
  const longest = rows[0]!.map((_, column) =>
    Math.max(...rows.map((row) => Math.min(row[column]!.length, 60)), 4),
  );
  const total = longest.reduce((sum, length) => sum + length, 0);
  return longest.map((length) =>
    Math.floor(BODY_BOX.w * (0.5 / longest.length + (0.5 * length) / total)),
  );
}

function placeTable(
  rows: string[][],
  colors: Palette,
  sizes: number[],
  colW = columnWidths(rows),
): TableShape | undefined {
  for (const size of sizes) {
    let tooWide = false;
    let spareLines = false;
    const placed = rows.map((row, index) => {
      const bold = index === 0;
      let most = 1;
      const cells = row.map((text, column) => {
        const width = colW[column]! - 2 * CELL_MARGIN.x;
        const checked = wrapText(text, width * CHECKED_WIDTH, size, bold);
        tooWide ||= checked.tooWide;
        most = Math.max(most, checked.lines.length);
        const { lines } = wrapText(text, width, size, bold);
        spareLines ||= lines.length < checked.lines.length;
        return {
          text,
          lines,
          bold,
          color: bold ? colors.onAccent : colors.ink,
          fill: bold ? colors.accent : index % 2 ? colors.panel : colors.background,
        };
      });
      return { h: rowHeight(most, size), cells };
    });
    const h = placed.reduce((sum, row) => sum + row.h, 0);
    // Large text is not worth a row with an empty line kept for a wider font.
    if (!tooWide && h <= BODY_BOX.h && !(spareLines && size > 16))
      return { kind: "table", ...BODY_BOX, h, size, colW, rows: placed };
  }
  return undefined;
}
