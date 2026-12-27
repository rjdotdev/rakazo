import type { Deck } from "@rakazo/contracts/deck";
import type { BodyKind, Look, Palette } from "./deck-look.js";
import { displayLine, plainText, steps } from "./deck-page.js";
import type { Box, DeckShape, Side, TableShape } from "./deck-shapes.js";
import { CELL_MARGIN, SLIDE } from "./deck-shapes.js";
import type { Marks } from "./deck-text.js";
import { arabicScale, CHECKED_WIDTH, isAmount, lineHeight, wrapText } from "./deck-text.js";

type ListSlide = Extract<Deck["slides"][number], { layout: "bullets" | "picture" }>;
type TableSlide = Extract<Deck["slides"][number], { layout: "table" }>;
type List = { part: string; box: Box; bullets: string[]; marks?: Marks; advice?: string };

/** Slides of one size group share a size: little, normal and much text. */
export const LIST_SIZES = [
  [28, 26, 24],
  [22, 20],
  [18, 16],
];
const TABLE_SIZES = [
  [24, 22, 20],
  [18, 16],
  [14, 12],
];
const STEP_SIZES = [[38, 35, 34, 32, 28, 24]];
const MANY_STEP_SIZES = [
  [32, 28, 24],
  [22, 20, 18],
];
const VALUE_SIZES = [steps(94, 64)];
const COMPARE_SIZES = [[33, 28, 24]];
/** The most points shown large, without marks. */
const SPARSE = 4;
/** Points to a column of a long list. */
const COLUMN_POINTS = 6;
const GUTTER = 32;
const BODY = { y: 144, h: 348 };
/** The most height a table row takes beyond its text. */
const ROW_H = 76;
/** Labels of two columns take this much of the body. */
const LABEL_H = 60;

export const wideBox = ({ margin }: Look): Box => ({ x: margin, w: SLIDE.w - 2 * margin, ...BODY });
export function halfBoxes(look: Look): [Box, Box] {
  const box = wideBox(look);
  const w = (box.w - GUTTER) / 2;
  return [
    { ...box, w },
    { ...box, x: box.x + w + GUTTER, w },
  ];
}

/** What is below the title at every size it fits in, largest first, and the sizes to choose from. */
type Body = { kind: BodyKind; sizes: number[][]; fits: Map<number, DeckShape[]> };

function fitting<T>(sizes: number[][], place: (size: number) => T | undefined): Map<number, T> {
  return new Map(
    sizes.flat().flatMap((size) => {
      const placed = place(size);
      return placed ? [[size, placed] as const] : [];
    }),
  );
}

/**
 * The shapes below each slide's title; empty where they do not fit. Slides of one kind with about as
 * much text share one size, so it does not change from slide to slide.
 */
export function placeBodies(
  slides: Deck["slides"],
  look: Look,
  colors: Palette,
): { kind: BodyKind; shapes?: DeckShape[] }[] {
  const tables = tableBodies(slides, look, colors);
  let inset = false;
  const bodies = slides.map((slide): Body | undefined => {
    if (slide.layout === "title" || slide.layout === "section") return undefined;
    if (slide.layout === "table") return tables.get(slide);
    const body = listBody(slide, !inset, look, colors);
    // A second short list in a row stands at the other edge.
    inset = body.kind === "sparse" && !inset;
    return body;
  });
  const largest = (body: Body | undefined) => body?.fits.keys().next().value ?? 0;
  return bodies.map((body) => {
    const group = body?.sizes.find((sizes) => sizes.includes(largest(body))) ?? [];
    const alike = bodies.filter(
      (other) => other?.sizes === body?.sizes && group.includes(largest(other)),
    );
    const shared = group.find((size) => alike.every((other) => other!.fits.has(size)));
    return { kind: body?.kind ?? "list", shapes: body?.fits.get(shared ?? largest(body)) };
  });
}

/** The first arrangement in which the slide's points fit. */
function listBody(slide: ListSlide, inset: boolean, look: Look, colors: Palette): Body {
  const arrangements: [BodyKind, number[][], (size: number) => DeckShape[] | undefined][] = [];
  const { bullets = [] } = slide;
  if (slide.layout === "bullets") {
    const { right, headings } = slide;
    if (right)
      arrangements.push(
        [
          "compare",
          VALUE_SIZES,
          (size) => placeValues([bullets, right], headings, look, colors, size),
        ],
        [
          "compare",
          COMPARE_SIZES,
          (size) => placeSides([bullets, right], headings, look, colors, size),
        ],
      );
    else if (slide.ordered && bullets.length > 1)
      arrangements.push([
        "steps",
        bullets.length > SPARSE ? MANY_STEP_SIZES : STEP_SIZES,
        (size) => placeSteps(bullets, look, colors, size),
      ]);
    else if (bullets.length > 1 && bullets.length <= SPARSE)
      arrangements.push([
        "sparse",
        look.sparse,
        (size) => placeSparse(bullets, inset, look, colors, size),
      ]);
    else if (bullets.length > COLUMN_POINTS && !slide.ordered)
      arrangements.push(["list", LIST_SIZES, (size) => placeReading(bullets, look, colors, size)]);
  }
  const lists = columnsOf(slide, look);
  const labels = slide.layout === "bullets" ? slide.headings : undefined;
  const list = (size: number) => placeLists(lists, labels, look, colors, size);
  for (const [kind, sizes, place] of arrangements) {
    // A long list falls back to one column within its sizes.
    const fits = fitting(
      sizes,
      (size) => place(size) ?? (sizes === LIST_SIZES ? list(size) : undefined),
    );
    if (fits.size) return { kind, sizes, fits };
  }
  return { kind: "list", sizes: LIST_SIZES, fits: fitting(LIST_SIZES, list) };
}

/** The bullet lists of a slide, each with the column it goes in. */
export function columnsOf(slide: ListSlide, look: Look): List[] {
  const [left, right] = halfBoxes(look);
  if (slide.layout === "picture")
    return slide.bullets
      ? [{ part: "bullet list", box: left, bullets: slide.bullets, marks: "bullet" }]
      : [];
  if (slide.right) {
    const below = slide.headings ? LABEL_H : 0;
    const advice = below ? "shorten it or continue the comparison on another slide" : undefined;
    const under = (box: Box) => ({ ...box, y: box.y + below, h: box.h - below });
    return [
      { part: "left column", box: under(left), bullets: slide.bullets, marks: "bullet", advice },
      { part: "right column", box: under(right), bullets: slide.right, marks: "bullet", advice },
    ];
  }
  const advice = slide.ordered
    ? "shorten it or continue on another slide"
    : "shorten it, move some to right (a second column) or continue on another slide";
  const marks = slide.ordered ? "number" : slide.bullets.length > 1 ? "bullet" : undefined;
  return [{ part: "bullet list", box: wideBox(look), bullets: slide.bullets, marks, advice }];
}

/** The bullet lists of a slide, side by side with their bullets level. */
function placeLists(
  lists: List[],
  labels: string[] | undefined,
  look: Look,
  colors: Palette,
  size: number,
): DeckShape[] | undefined {
  const shapes = all(
    lists.map(({ box, bullets, marks }) =>
      plainText(bullets, box, [size], { marks, color: colors.ink, side: "start", align: "top" }),
    ),
  );
  const heads = labels ? placeLabels(labels, look, colors) : [];
  if (!shapes || !heads) return undefined;
  const gap = Math.min(...shapes.map((shape) => shape.gap));
  return [...heads, ...shapes.map((shape) => ({ ...shape, gap }))];
}

/** A long list of short points in two columns, read one after the other. */
function placeReading(bullets: string[], look: Look, colors: Palette, size: number) {
  const half = Math.ceil(bullets.length / 2);
  const [left, right] = halfBoxes(look);
  const columns = [
    { part: "", box: left, bullets: bullets.slice(0, half), marks: "bullet" as const },
    { part: "", box: right, bullets: bullets.slice(half), marks: "bullet" as const },
  ];
  const shapes =
    size < LIST_SIZES[0]!.at(-1)! ? undefined : placeLists(columns, undefined, look, colors, size);
  return shapes?.every(
    (shape) => shape.kind === "text" && shape.paragraphs.every(({ lines }) => lines.length === 1),
  )
    ? shapes
    : undefined;
}

type Rows = { x: number; w: number; top: number; slot: number; align?: "top" | "middle" };

/** Points at even distances, each in a row of its own. */
function placeRows(
  bullets: string[],
  { x, w, top, slot, align = "middle" }: Rows,
  size: number,
  look: { bold?: boolean; color: string; side: Side },
) {
  return all(
    bullets.map((bullet, row) =>
      plainText([bullet], { x, w, y: top + row * slot, h: slot - 6 }, [size], { ...look, align }),
    ),
  );
}

/** A few points without marks, in the manner of the look. */
function placeSparse(
  bullets: string[],
  inset: boolean,
  look: Look,
  colors: Palette,
  size: number,
): DeckShape[] | undefined {
  const { x, w } = wideBox(look);
  const color = colors.ink;
  const slot = Math.floor(BODY.h / bullets.length);
  if (look.face.serif) {
    const place = { x, w, slot: Math.min(slot, 101), top: 0 };
    place.top = BODY.y + 22 + (BODY.h - 22 - place.slot * bullets.length) / 2;
    const side = inset ? "center" : "start";
    const rows = placeRows(bullets, place, size, { color, side });
    const lines = bullets.slice(1).map((_, row) => ({
      ...{ kind: "rect" as const, x: inset ? (SLIDE.w - 202) / 2 : x, w: 202, h: 1 },
      ...{ y: place.top + (row + 1) * place.slot - 3, color: colors.accentInk },
    }));
    return rows && [...rows, ...lines];
  }
  if (look.face.bold)
    return placeRows(bullets, { x, w, top: BODY.y + 8, slot }, size, {
      bold: true,
      color,
      side: "start",
    })?.map((row, index) =>
      inset && index % 2 && row.paragraphs[0]!.lines.length === 1
        ? { ...row, side: "end" as const }
        : row,
    );
  const top = BODY.y + 18;
  for (const from of inset ? [222, x] : [x]) {
    const place = { x: from, w: SLIDE.w - look.margin - from };
    const rows = placeRows(bullets, { ...place, top: top + 3, slot }, size, {
      color,
      side: "start",
    });
    if (rows)
      return [
        ...rows,
        ...bullets.map((_, row) => ({
          ...{ kind: "rect" as const, ...place, y: top + row * slot, h: 1.5, color },
        })),
      ];
  }
  return undefined;
}

/** Actions with large numbers, in the manner of the look; more than a few in two columns. */
function placeSteps(
  bullets: string[],
  look: Look,
  colors: Palette,
  size: number,
): DeckShape[] | undefined {
  const count = bullets.length;
  const many = count > SPARSE;
  const { x, w } = wideBox(look);
  const ink = { bold: look.face.bold, color: colors.ink, side: "start" as const };
  const index = { ...look.face, color: colors.accentInk };
  const number = (
    row: number,
    at: { x: number; w: number; size: number; base: number; side: Side },
  ) =>
    displayLine(
      look.face.serif ? `${row + 1}.` : String(row + 1).padStart(2, "0"),
      { ...at, sizes: [at.size], base: () => at.base },
      look,
      { ...index, side: at.side },
    );
  const mark = look.numbers[many ? "many" : "few"];
  if (!mark) {
    const gutter = 26;
    const column = (w - gutter * (count - 1)) / count;
    return all(
      bullets.flatMap((bullet, row) => {
        const left = x + row * (column + gutter);
        const box = { x: left, y: 376, w: column, h: 90 };
        return [
          number(row, { x: left - 4, w: column, size: 127, base: 305, side: "start" }),
          size > 34 ? undefined : plainText([bullet], box, [size], { ...ink, align: "top" }),
        ];
      }),
    );
  }
  const serif = look.face.serif;
  if (size > (serif ? 38 : 35)) return undefined;
  const columns = many ? halfBoxes(look) : [wideBox(look)];
  const rows = Math.ceil(count / columns.length);
  const slot = Math.min(serif ? 109 : 118, Math.floor(BODY.h / rows) + 2);
  const top = serif ? BODY.y + 12 + (BODY.h - 12 - slot * rows) / 2 : BODY.y + 10;
  // Text of several lines keeps off the next row's rule.
  const h = many ? slot * 0.88 : slot - 6;
  return all(
    columns.flatMap((column, at) =>
      bullets.slice(at * rows, (at + 1) * rows).flatMap((bullet, row) => {
        const y = top + row * slot;
        const from = column.x + mark.text;
        const box = { x: from, w: column.x + column.w - from, y, h };
        // A reader without Arial's Arabic shows a wider one.
        const wider = CHECKED_WIDTH / (arabicScale(bullet, ink.bold ?? false) ?? 1);
        const narrow = { ...box, w: box.w / Math.max(1, wider) };
        const base = y + h / 2 + mark.size * (serif ? 0.3 : 0.34);
        return [
          ...(serif
            ? []
            : [{ kind: "rect" as const, x: column.x, w: column.w, y, h: 1.4, color: colors.ink }]),
          number(at * rows + row, { ...mark, x: column.x + mark.x, base }),
          plainText([bullet], narrow, [size], { ...ink, align: "middle" }) &&
            plainText([bullet], box, [size], { ...ink, align: "middle" }),
        ];
      }),
    ),
  );
}

/** The labels of two columns, in one size. */
export function placeLabels(
  labels: string[],
  look: Look,
  colors: Palette,
  base = BODY.y + 38,
): DeckShape[] | undefined {
  const sizes = look.face.serif || look.face.bold ? [42, 36, 30, 24] : [30, 24];
  const boxes = halfBoxes(look);
  const color = colors[look.face.serif || look.face.bold ? "accentInk" : "ink"];
  for (const size of base < 200 ? sizes.filter((size) => size <= 36) : sizes) {
    const heads = all(
      labels.map((label, side) =>
        displayLine(label, { ...boxes[side]!, sizes: [size], base: () => base }, look, {
          ...{ ...look.face, color, side: look.side },
        }),
      ),
    );
    if (heads) return heads;
  }
  return undefined;
}

const sideRules = (look: Look, colors: Palette): DeckShape[] =>
  look.face.serif || look.face.bold
    ? []
    : halfBoxes(look).map(({ x, w }) => ({
        kind: "rect",
        x,
        y: 171,
        w,
        h: 1.8,
        color: colors.ink,
      }));

/** Two amounts side by side, each with a few words. */
function placeValues(
  sides: string[][],
  labels: string[] | undefined,
  look: Look,
  colors: Palette,
  size: number,
): DeckShape[] | undefined {
  if (!sides.every(([value, ...more]) => isAmount(value!) && more.length < 2)) return undefined;
  const heads = labels ? placeLabels(labels, look, colors, 225) : [];
  const boxes = halfBoxes(look);
  return all([
    ...sideRules(look, colors),
    ...(heads ?? [undefined]),
    ...sides.flatMap(([value, words], side) => {
      const { x, w } = boxes[side]!;
      const face = { ...look.face, color: colors.accentInk, side: look.side };
      const box = { x, y: 424, w, h: 68 };
      return [
        displayLine(value!, { x, w, sizes: [size], base: () => 371 }, look, face),
        ...(words
          ? [
              plainText([words], box, [26, 24], {
                color: colors.ink,
                side: look.side,
                align: "top",
              }),
            ]
          : []),
      ];
    }),
  ]);
}

/** Two short lists side by side with their points level. */
function placeSides(
  sides: string[][],
  labels: string[] | undefined,
  look: Look,
  colors: Palette,
  size: number,
): DeckShape[] | undefined {
  const count = Math.max(...sides.map(({ length }) => length));
  if (count > SPARSE) return undefined;
  const heads = labels ? placeLabels(labels, look, colors, 222) : [];
  const top = labels ? 266 : 188;
  const slot = Math.min(labels ? 74 : 92, Math.floor((BODY.y + BODY.h - top) / count));
  const boxes = halfBoxes(look);
  return all([
    ...sideRules(look, colors),
    ...(heads ?? [undefined]),
    ...sides.flatMap((bullets, side) => {
      const { x, w } = boxes[side]!;
      const place = { x, w, top, slot, align: "top" as const };
      return placeRows(bullets, place, size, { color: colors.ink, side: look.side }) ?? [undefined];
    }),
  ]);
}

/** Every shape, or undefined when one is missing because it does not fit. */
function all<T>(shapes: (T | undefined)[]): T[] | undefined {
  const placed = shapes.filter((shape) => shape !== undefined);
  return placed.length === shapes.length ? placed : undefined;
}

const headerOf = ({ rows }: TableSlide) => JSON.stringify(rows[0]);

/** Which part of a table over several slides in a row this is. */
export function partOf(slides: Deck["slides"], index: number): { part: number; parts: number } {
  const same = (at: number) => {
    const [slide, other] = [slides[index], slides[at]];
    return (
      slide?.layout === "table" && other?.layout === "table" && headerOf(slide) === headerOf(other)
    );
  };
  let [first, last] = [index, index];
  while (same(first - 1)) first -= 1;
  while (same(last + 1)) last += 1;
  return { part: index - first + 1, parts: last - first + 1 };
}

/** Tables with the same header are one over several slides: they share column widths and size. */
function tableBodies(slides: Deck["slides"], look: Look, colors: Palette): Map<TableSlide, Body> {
  const tables = slides.filter((slide) => slide.layout === "table");
  const { w } = wideBox(look);
  return new Map(
    [...new Set(tables.map(headerOf))].flatMap((header) => {
      const parts = tables.filter((table) => headerOf(table) === header);
      const widths = columnWidths(
        parts.flatMap(({ rows }) => rows),
        w,
      );
      const together = fitting(TABLE_SIZES, (size) =>
        all(parts.map(({ rows }) => placeTable(rows, look, colors, size, widths))),
      );
      return parts.map((part, index): [TableSlide, Body] => [
        part,
        {
          kind: "table",
          sizes: TABLE_SIZES,
          fits: together.size
            ? new Map([...together].map(([size, placed]) => [size, [placed[index]!]]))
            : fitting(TABLE_SIZES, (size) => {
                const alone = placeTable(part.rows, look, colors, size, columnWidths(part.rows, w));
                return alone && [alone];
              }),
        },
      ]);
    }),
  );
}

/** Each column gets at least half an equal share, and the rest by its longest cell. */
function columnWidths(rows: string[][], width: number): number[] {
  const longest = rows[0]!.map((_, column) =>
    Math.max(...rows.map((row) => Math.min(row[column]!.length, 60)), 4),
  );
  const total = longest.reduce((sum, length) => sum + length, 0);
  return longest.map((length) =>
    Math.floor(width * (0.5 / longest.length + (0.5 * length) / total)),
  );
}

/** The width of a cell's text. */
const cellWidth = (column: number) => column - 2 * CELL_MARGIN.x;
const rowHeight = (lines: number, size: number) => lines * lineHeight(size) + 2 * CELL_MARGIN.y;

export function hasWideWord(rows: string[][], look: Look): boolean {
  const widths = columnWidths(rows, wideBox(look).w).map(
    (width) => cellWidth(width) * CHECKED_WIDTH,
  );
  const smallest = TABLE_SIZES.at(-1)!.at(-1)!;
  return rows.some((row, index) =>
    row.some((text, column) => wrapText(text, widths[column]!, smallest, index === 0).tooWide),
  );
}

/** Its rows grow into space left over. */
function placeTable(
  rows: string[][],
  look: Look,
  colors: Palette,
  size: number,
  colW: number[],
): TableShape | undefined {
  let tooWide = false;
  let spareLines = false;
  const plain = !look.face.serif && !look.face.bold;
  const header = plain
    ? { color: colors.background, fill: colors.ink }
    : { color: colors.onAccent, fill: colors.accent };
  // A column of amounts ends at one edge, so that their sizes compare.
  const sides = rows[0]!.map((_, column): Side => {
    const cells = rows.slice(1).flatMap((row) => row[column] || []);
    return cells.length && cells.every(isAmount) ? "end" : "start";
  });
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
        ...{ text, lines, bold, side: sides[column]! },
        ...(bold
          ? header
          : { color: colors.ink, fill: index % 2 ? colors.background : colors.panel }),
      };
    });
    return { h: rowHeight(most, size), cells };
  });
  const height = placed.reduce((sum, row) => sum + row.h, 0);
  // Large text is not worth a row with an empty line kept for a wider font.
  if (tooWide || height > BODY.h || (spareLines && size > 16)) return undefined;
  const spare = Math.min(ROW_H - rowHeight(1, size), Math.floor((BODY.h - height) / rows.length));
  return {
    kind: "table",
    ...wideBox(look),
    y: BODY.y + 2,
    h: height + spare * rows.length,
    size,
    colW,
    rows: placed.map((row) => ({ ...row, h: row.h + spare })),
  };
}
