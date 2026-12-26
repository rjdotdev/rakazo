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
/** For little, normal and much text: slides of one group share a size. */
const LIST_SIZES = [
  [28, 26, 24],
  [22, 20],
  [18, 16],
];
const TABLE_SIZES = [
  [24, 22, 20],
  [18, 16],
  [14, 12],
];
/** The most a row grows when its table leaves space. */
const ROW_SPARE = 24;
/** Little text fills the slide as panels, each with a bar at its starting edge. */
const PANEL = { rows: 4, gap: 16, bar: 6, margin: { x: 28, y: 10 }, sizes: [[36, 32, 28, 24]] };
export const CELL_MARGIN = { x: 8, y: 5 };
const TOO_WIDE =
  "one word is wider than its box, so shorten it; for a web address, name the site here and put the address in the notes";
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
  const bodies = placeBodies(slides, colors);
  let rtl = false;
  const placed = slides.map((slide, index): PlacedSlide => {
    const shapes: DeckShape[] = [];
    const finish = (background: string) => {
      // A slide without letters runs like the one before it.
      rtl = readsFromRight(shapes) ?? rtl;
      return { background, rtl, shapes: rtl ? shapes.map(mirror) : shapes };
    };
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
            ? TOO_WIDE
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
      return finish(plain ? colors.panel : colors[cover.background]);
    }

    shapes.push({ kind: "rect", ...mark, color: colors.accent });
    text("title", TITLE_BOX, [slide.title], [36, 32, 28, 24], {
      bold: true,
      color: colors.ink,
      align: "middle",
    });
    const body = bodies[index];
    if (body) shapes.push(...body);
    else if (slide.layout === "table")
      problem(
        "table",
        hasWideWord(slide.rows)
          ? TOO_WIDE
          : `${DECK_MAX_ROWS} rows fit, header included, if every cell takes one line, so shorten its cells, use fewer columns or continue on another slide`,
      );
    else
      for (const { part, box, bullets, advice } of columnsOf(slide))
        text(part, box, bullets, LIST_SIZES.at(-1)!.slice(-1), {
          color: colors.ink,
          bulleted: true,
          advice,
        });
    if (slide.layout === "picture") {
      const box = slide.bullets ? RIGHT_BOX : BODY_BOX;
      shapes.push({ kind: "picture", ...box, name: slide.picture });
    }
    return finish(colors.background);
  });
  return { slides: placed, problems };
}

/** What is below the title at every size it fits in, largest first, and the sizes to choose from. */
type Body = { sizes: number[][]; fits: Map<number, DeckShape[]> };

function fitting<T>(sizes: number[][], place: (size: number) => T | undefined): Map<number, T> {
  return new Map(
    sizes.flat().flatMap((size) => {
      const placed = place(size);
      return placed ? [[size, placed] as const] : [];
    }),
  );
}

/**
 * The shapes below each slide's title; undefined where they do not fit. Panels, lists and tables
 * with about as much text each share one size, so it does not change from slide to slide.
 */
function placeBodies(slides: Deck["slides"], colors: Palette): (DeckShape[] | undefined)[] {
  const tables = tableBodies(slides, colors);
  const bodies = slides.map((slide): Body | undefined => {
    if (slide.layout === "title" || slide.layout === "section") return undefined;
    if (slide.layout === "table") return tables.get(slide);
    const lists = columnsOf(slide);
    const panels = fitting(PANEL.sizes, (size) => placePanels(lists, colors, size));
    if (panels.size) return { sizes: PANEL.sizes, fits: panels };
    return {
      sizes: LIST_SIZES,
      fits: fitting(LIST_SIZES, (size) => placeLists(lists, colors, size)),
    };
  });
  const largest = (body: Body | undefined) => body?.fits.keys().next().value ?? 0;
  return bodies.map((body) => {
    const group = body?.sizes.find((sizes) => sizes.includes(largest(body))) ?? [];
    const alike = bodies.filter(
      (other) => other?.sizes === body?.sizes && group.includes(largest(other)),
    );
    const shared = group.find((size) => alike.every((other) => other!.fits.has(size)));
    return body?.fits.get(shared ?? largest(body));
  });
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

/** A few short bullets as panels that fill their columns. */
function placePanels(lists: List[], colors: Palette, size: number): DeckShape[] | undefined {
  const rows = Math.max(1, ...lists.map(({ bullets }) => bullets.length));
  if (rows > PANEL.rows) return undefined;
  const h = Math.floor((BODY_BOX.h - PANEL.gap * (rows - 1)) / rows);
  const { x, y } = PANEL.margin;
  const boxes: DeckShape[] = [];
  const texts: DeckShape[] = [];
  for (const { box: column, bullets } of lists)
    for (const [row, text] of bullets.entries()) {
      const box = { ...column, y: column.y + row * (h + PANEL.gap), h };
      const inside = { x: box.x + x, y: box.y + y, w: box.w - 2 * x, h: box.h - 2 * y };
      const fit = fitText([text], inside, [size], {});
      if ("most" in fit) return undefined;
      boxes.push(
        { kind: "rect", ...box, color: colors.panel },
        { kind: "rect", ...box, w: PANEL.bar, color: colors.accent },
      );
      const look = { bold: false, bulleted: false, align: "middle" as const, color: colors.ink };
      texts.push({ kind: "text", ...inside, ...fit, ...look });
    }
  return [...boxes, ...texts];
}

/** The bullet lists of a slide, side by side with their bullets level. */
function placeLists(lists: List[], colors: Palette, size: number): DeckShape[] | undefined {
  const look = { bold: false, bulleted: true, align: "top" as const, color: colors.ink };
  const shapes: TextShape[] = [];
  for (const { box, bullets } of lists) {
    const fit = fitText(bullets, box, [size], look);
    if ("most" in fit) return undefined;
    shapes.push({ kind: "text", ...box, ...fit, ...look });
  }
  const gap = Math.min(...shapes.map((shape) => shape.gap));
  return shapes.map((shape) => ({ ...shape, gap }));
}

type TableSlide = Extract<Deck["slides"][number], { layout: "table" }>;

/** Tables with the same header are one over several slides: they share column widths and size. */
function tableBodies(slides: Deck["slides"], colors: Palette): Map<TableSlide, Body> {
  const tables = slides.filter((slide) => slide.layout === "table");
  const headerOf = ({ rows }: TableSlide) => JSON.stringify(rows[0]);
  return new Map(
    [...new Set(tables.map(headerOf))].flatMap((header) => {
      const parts = tables.filter((table) => headerOf(table) === header);
      const widths = columnWidths(parts.flatMap(({ rows }) => rows));
      const together = fitting(TABLE_SIZES, (size) => {
        const placed = parts.flatMap(({ rows }) => placeTable(rows, colors, size, widths) ?? []);
        return placed.length === parts.length ? placed : undefined;
      });
      return parts.map((part, index): [TableSlide, Body] => [
        part,
        {
          sizes: TABLE_SIZES,
          fits: together.size
            ? new Map([...together].map(([size, placed]) => [size, [placed[index]!]]))
            : fitting(TABLE_SIZES, (size) => {
                const alone = placeTable(part.rows, colors, size, columnWidths(part.rows));
                return alone && [alone];
              }),
        },
      ]);
    }),
  );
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

/** The width of a cell's text. */
const cellWidth = (column: number) => column - 2 * CELL_MARGIN.x;

function hasWideWord(rows: string[][]): boolean {
  const widths = columnWidths(rows).map((width) => cellWidth(width) * CHECKED_WIDTH);
  const smallest = TABLE_SIZES.at(-1)!.at(-1)!;
  return rows.some((row, index) =>
    row.some((text, column) => wrapText(text, widths[column]!, smallest, index === 0).tooWide),
  );
}

/** Its rows grow into space left over. */
function placeTable(
  rows: string[][],
  colors: Palette,
  size: number,
  colW: number[],
): TableShape | undefined {
  let tooWide = false;
  let spareLines = false;
  const placed = rows.map((row, index) => {
    const bold = index === 0;
    let most = 1;
    const cells = row.map((text, column) => {
      const width = cellWidth(colW[column]!);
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
  const height = placed.reduce((sum, row) => sum + row.h, 0);
  // Large text is not worth a row with an empty line kept for a wider font.
  if (tooWide || height > BODY_BOX.h || (spareLines && size > 16)) return undefined;
  const spare = Math.min(ROW_SPARE, Math.floor((BODY_BOX.h - height) / rows.length));
  return {
    kind: "table",
    ...BODY_BOX,
    h: height + spare * rows.length,
    size,
    colW,
    rows: placed.map((row) => ({ ...row, h: row.h + spare })),
  };
}
