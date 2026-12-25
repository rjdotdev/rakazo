import type { Deck, DeckStyle } from "@rakazo/contracts/deck";
import { CHECKED_WIDTH, fitText, lineHeight, wrapText } from "./deck-text.js";

/** Slide sizes and positions are in points. */
export const SLIDE = { w: 960, h: 540 };
type Box = { x: number; y: number; w: number; h: number };
type Cell = { text: string; lines: string[]; bold: boolean; color: string; fill: string };
export type DeckShape =
  | ({ kind: "rect"; color: string } & Box)
  | ({ kind: "picture"; name: string } & Box)
  | ({ kind: "table"; size: number; colW: number[]; rows: { h: number; cells: Cell[] }[] } & Box)
  | ({
      kind: "text";
      paragraphs: { text: string; lines: string[] }[];
      bulleted: boolean;
      size: number;
      gap: number;
      bold: boolean;
      color: string;
      align: "top" | "middle" | "bottom";
    } & Box);
export type PlacedSlide = { background: string; rtl: boolean; shapes: DeckShape[] };

/** Whether most letters of the whole deck are Hebrew or Arabic. */
function readsFromRight(shapes: DeckShape[]): boolean {
  const text = shapes
    .flatMap((shape) => {
      if (shape.kind === "text") return shape.paragraphs;
      return shape.kind === "table" ? shape.rows.flatMap((row) => row.cells) : [];
    })
    .map((part) => part.text)
    .join("");
  const letters = text.match(/\p{L}/gu) ?? [];
  const fromRight = letters.filter((letter) =>
    /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(letter),
  );
  return fromRight.length > letters.length / 2;
}

/** The library cannot reverse a table's columns, so its cells are given in reverse order. */
function mirror(shape: DeckShape): DeckShape {
  const x = SLIDE.w - shape.x - shape.w;
  if (shape.kind !== "table") return { ...shape, x };
  const rows = shape.rows.map((row) => ({ ...row, cells: row.cells.toReversed() }));
  return { ...shape, x, rows, colW: shape.colW.toReversed() };
}

type Look = {
  background: string;
  ink: string;
  muted: string;
  accent: string;
  panel: string;
  cover: { background: string; ink: string; muted: string; shapes: (Box & { color: string })[] };
  mark: Box;
};
const LOOKS: Record<DeckStyle, Look> = {
  Clean: {
    background: "FFFFFF",
    ink: "1B2430",
    muted: "4A5666",
    accent: "1F5FD0",
    panel: "EEF3FB",
    cover: {
      background: "FFFFFF",
      ink: "1B2430",
      muted: "4A5666",
      shapes: [{ x: 0, y: 0, w: 28, h: 540, color: "1F5FD0" }],
    },
    mark: { x: 0, y: 48, w: 10, h: 60 },
  },
  Bold: {
    background: "141B34",
    ink: "FFFFFF",
    muted: "C9D1EA",
    accent: "FFB23E",
    panel: "232D52",
    cover: {
      background: "FFB23E",
      ink: "141B34",
      muted: "2B3152",
      shapes: [{ x: 0, y: 440, w: 960, h: 100, color: "141B34" }],
    },
    mark: { x: 0, y: 0, w: 960, h: 14 },
  },
  Warm: {
    background: "FBF5EC",
    ink: "3A2A20",
    muted: "6A5546",
    accent: "B4492D",
    panel: "F1E4D2",
    cover: {
      background: "B4492D",
      ink: "FFFFFF",
      muted: "FBE6DB",
      shapes: [{ x: 760, y: 0, w: 200, h: 540, color: "8F3620" }],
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
  [20, 18, 16],
  [14, 12],
];
export const CELL_MARGIN = { x: 8, y: 5 };
const rowHeight = (lines: number, size: number) => lines * lineHeight(size) + 2 * CELL_MARGIN.y;

/**
 * Puts each slide's words and pictures in fixed boxes that never overlap. The same placement
 * draws the samples and writes the file. A text too long for its box is a problem, not a shape.
 */
export function placeDeck({ style, slides }: Deck): { slides: PlacedSlide[]; problems: string[] } {
  const look = LOOKS[style];
  const problems: string[] = [];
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
      const { cover } = look;
      const plain = slide.layout === "section";
      const colors = plain ? { ink: look.ink, muted: look.muted } : cover;
      shapes.push(
        ...(plain
          ? [{ kind: "rect" as const, x: 80, y: 334, w: 72, h: 8, color: look.accent }]
          : cover.shapes.map((shape) => ({ kind: "rect" as const, ...shape }))),
      );
      text("title", { x: 80, y: 150, w: 660, h: 170 }, [slide.title], [50, 42, 36], {
        bold: true,
        color: colors.ink,
        align: "bottom",
      });
      if (slide.text)
        text("text", { x: 80, y: plain ? 360 : 332, w: 660, h: 92 }, [slide.text], [24, 20, 18], {
          color: colors.muted,
        });
      return { background: plain ? look.panel : cover.background, shapes };
    }

    shapes.push({ kind: "rect", ...look.mark, color: look.accent });
    text("title", TITLE_BOX, [slide.title], [32, 28, 24], {
      bold: true,
      color: look.ink,
      align: "middle",
    });
    const body = { color: look.ink, bulleted: true };
    const sizes = BODY_SIZES.flat();
    if (slide.layout === "bullets") {
      if (slide.right) {
        text("left column", LEFT_BOX, slide.bullets, sizes, body);
        text("right column", RIGHT_BOX, slide.right, sizes, body);
      } else
        text("bullet list", BODY_BOX, slide.bullets, sizes, {
          ...body,
          advice: "shorten it, move some to right (a second column) or continue on another slide",
        });
    } else if (slide.layout === "picture") {
      if (slide.bullets) text("bullet list", LEFT_BOX, slide.bullets, sizes, body);
      const box = slide.bullets ? RIGHT_BOX : BODY_BOX;
      shapes.push({ kind: "picture", ...box, name: slide.picture });
    } else {
      const table = placeTable(slide.rows, look, TABLE_SIZES.flat());
      if (table) shapes.push(table);
      else
        problem(
          "table",
          `${Math.floor(BODY_BOX.h / rowHeight(1, Math.min(...TABLE_SIZES.flat())))} rows fit, header included, if every cell takes one line, so shorten its cells, use fewer columns or continue on another slide`,
        );
    }
    return { background: look.background, shapes };
  });
  evenOutBullets(placed.map(({ shapes }) => shapes));
  evenOutTables(
    placed.flatMap(({ shapes }) => shapes),
    look,
  );
  const rtl = readsFromRight(placed.flatMap(({ shapes }) => shapes));
  return {
    slides: placed.map(({ background, shapes }) => ({
      background,
      rtl,
      shapes: rtl ? shapes.map(mirror) : shapes,
    })),
    problems,
  };
}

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
      for (const column of columns) {
        const texts = column.paragraphs.map(({ text }) => text);
        Object.assign(column, fitText(texts, column, [size], column));
      }
      const gap = Math.min(...columns.map((column) => column.gap));
      for (const column of columns) column.gap = gap;
    }
  }
}

/** Tables with about as much text share one size too. */
function evenOutTables(shapes: DeckShape[], look: Look) {
  const tables = shapes.flatMap((shape) =>
    shape.kind === "table"
      ? [{ shape, rows: shape.rows.map(({ cells }) => cells.map(({ text }) => text)) }]
      : [],
  );
  for (const sizes of TABLE_SIZES) {
    const alike = tables.filter(({ shape }) => sizes.includes(shape.size));
    const placed = sizes
      .map((size) => alike.map(({ rows }) => placeTable(rows, look, [size])))
      .find((all) => all.every(Boolean));
    for (const [index, { shape }] of alike.entries()) Object.assign(shape, placed![index]);
  }
}

/** Where a picture sits in its box: whole and centered. */
export function pictureInBox(box: Box, picture: { width: number; height: number }): Box {
  const scale = Math.min(box.w / picture.width, box.h / picture.height);
  const w = picture.width * scale;
  const h = picture.height * scale;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

function placeTable(rows: string[][], look: Look, sizes: number[]): DeckShape | undefined {
  // Each column gets at least half an equal share, and the rest by its longest cell.
  const longest = rows[0]!.map((_, column) =>
    Math.max(...rows.map((row) => Math.min(row[column]!.length, 60)), 4),
  );
  const total = longest.reduce((sum, length) => sum + length, 0);
  const colW = longest.map((length) =>
    Math.floor(BODY_BOX.w * (0.5 / longest.length + (0.5 * length) / total)),
  );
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
          color: bold ? look.background : look.ink,
          fill: bold ? look.accent : index % 2 ? look.panel : look.background,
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
