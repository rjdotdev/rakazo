import type { DisplayFace, Marks } from "./deck-text.js";

/** Slide sizes and positions are in points. */
export const SLIDE = { w: 960, h: 540 };
export type Box = { x: number; y: number; w: number; h: number };
/** Where a line stands, in reading direction: the end is the left edge of a right-to-left slide. */
export type Side = "start" | "center" | "end";
type Cell = {
  text: string;
  lines: string[];
  bold: boolean;
  color: string;
  fill: string;
  side: Side;
};
export type TableShape = {
  kind: "table";
  size: number;
  colW: number[];
  rows: { h: number; cells: Cell[] }[];
} & Box;
/** A paragraph can have a color and a side of its own. */
export type Paragraph = { text: string; lines: string[]; color?: string; side?: Side };
export type TextShape = {
  kind: "text";
  paragraphs: Paragraph[];
  marks?: Marks;
  size: number;
  /** From one line to the next, in points. */
  pitch: number;
  gap: number;
  color: string;
  align: "top" | "middle" | "bottom";
  side: Side;
  /** The lines are part of the design, so the file breaks them there too. */
  broken?: boolean;
} & DisplayFace &
  Box;
export type DeckShape =
  | ({ kind: "rect"; color: string } & Box)
  | ({ kind: "picture"; name: string } & Box)
  | TableShape
  | TextShape;
export type PlacedSlide = { background: string; rtl: boolean; shapes: DeckShape[] };

export const CELL_MARGIN = { x: 8, y: 5 };

/** Where a picture sits in its box: whole and centered, or at the slide's edge its box is at. */
export function pictureInBox(box: Box, picture: { width: number; height: number }): Box {
  const scale = Math.min(box.w / picture.width, box.h / picture.height);
  const w = picture.width * scale;
  const h = picture.height * scale;
  const free = box.w - w;
  const [left, right] = [box.x === 0, box.x + box.w === SLIDE.w];
  const x = box.x + (left === right ? free / 2 : left ? 0 : free);
  return { x, y: box.y + (box.h - h) / 2, w, h };
}

/** The library cannot reverse a table's columns, so its cells are given in reverse order. */
export function mirror(shape: DeckShape): DeckShape {
  const x = SLIDE.w - shape.x - shape.w;
  if (shape.kind !== "table") return { ...shape, x };
  const rows = shape.rows.map((row) => ({ ...row, cells: row.cells.toReversed() }));
  return { ...shape, x, rows, colW: shape.colW.toReversed() };
}
