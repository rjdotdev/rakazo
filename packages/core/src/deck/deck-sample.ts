import { escapeXml } from "../plot/plot-spec.js";
import type { DeckPicture } from "./deck-file.js";
import { BASELINE } from "./deck-page.js";
import type { DeckShape, PlacedSlide, Side } from "./deck-shapes.js";
import { CELL_MARGIN, pictureInBox, SLIDE } from "./deck-shapes.js";
import type { DisplayFace } from "./deck-text.js";
import { lineHeight, markIndent, runsFromRight, textWidth } from "./deck-text.js";

/** Above, between and below the slides; two slides make the 2:3 picture mobile shows uncropped. */
const GAP = 120;
// Liberation Sans has the widths of the file's Arial. It has no Arabic, so lines with Arabic come
// from a wider font, drawn smaller to keep the file's lines.
const FONTS = "Liberation Sans, Arial, DejaVu Sans, sans-serif";
const SERIF_FONTS = `Liberation Serif, Times New Roman, ${FONTS}`;
const ARABIC = { fonts: "DejaVu Sans, sans-serif", regular: 0.74, bold: 0.65 };
const EMOJI =
  /(?:[0-9#*]\ufe0f?\u20e3|\p{Emoji_Presentation}|\p{Extended_Pictographic})(?:\p{Emoji_Modifier}|\ufe0f|\u200d\p{Extended_Pictographic})*/gu;
// The library that makes the samples draws color as blots, so they leave these emoji out. Signs such
// as ✔ and ☀ are drawn like letters unless the text asks for the picture.
const COLORED = /[\ufe0f\u20e3]|\p{Emoji_Presentation}/u;
// What the server's Latin font can draw, for a server that cannot list its fonts.
const LATIN_FONT =
  /^(?![\u3000-\u303f\uff00-\uffef\u{10000}-\u{10ffff}\p{Emoji_Presentation}])[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Common}\p{Script=Inherited}]$/u;
const latinGlyph = (char: string) => LATIN_FONT.test(char);

type Pen = {
  rtl: boolean;
  hasGlyph: (char: string) => boolean;
  pictures: Record<string, DeckPicture>;
  /** Collects what a line was to show and does not. */
  missing: Set<string>;
  /** Whether the program that draws this has color. */
  emoji: boolean;
};

/**
 * One style's sample as an SVG: the slides under each other, with the style's name below. A line
 * with a character no font has is drawn as a bar, not as broken squares, and a picture not given
 * yet as a plain box. `missing` names the emoji and characters it does not show.
 */
export function deckSampleSvg(
  slides: PlacedSlide[],
  name: string,
  hasGlyph: Pen["hasGlyph"] = latinGlyph,
  pictures: Pen["pictures"] = {},
): { svg: string; missing: string[] } {
  const height = slides.length * (SLIDE.h + GAP) + GAP;
  const missing = new Set<string>();
  const drawn = slides.map(
    (slide, index) =>
      `<g transform="translate(0 ${GAP + index * (SLIDE.h + GAP)})">${drawSlide(slide, { hasGlyph, pictures, missing, emoji: false }, "#D5D9E0")}</g>`,
  );
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE.w}" height="${height}" font-family="${FONTS}">${drawn.join("")}<text x="${SLIDE.w / 2}" y="${height - 40}" text-anchor="middle" font-size="56" font-weight="bold" fill="#1B2430">${escapeXml(name)}</text></svg>`;
  return { svg, missing: [...missing] };
}

/** One slide as an SVG, a page of the PDF, and what it was to show and does not. */
export function deckPageSvg(
  slide: PlacedSlide,
  { hasGlyph = latinGlyph, pictures = {} }: Partial<Pick<Pen, "hasGlyph" | "pictures">>,
): { svg: string; missing: string[] } {
  const missing = new Set<string>();
  const drawn = drawSlide(slide, { hasGlyph, pictures, missing, emoji: true });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE.w}pt" height="${SLIDE.h}pt" viewBox="0 0 ${SLIDE.w} ${SLIDE.h}" font-family="${FONTS}">${drawn}</svg>`;
  return { svg, missing: [...missing] };
}

function drawSlide(
  { background, rtl, shapes }: PlacedSlide,
  pen: Omit<Pen, "rtl">,
  edge = "none",
): string {
  const ground = `<rect width="${SLIDE.w}" height="${SLIDE.h}" fill="#${background}" stroke="${edge}"/>`;
  return ground + shapes.map((shape) => drawShape(shape, { ...pen, rtl })).join("");
}

/** Where a line of a box is anchored: its left edge, middle or right edge. */
const anchorOf = ({ x, w }: { x: number; w: number }, side: Side, rtl: boolean) =>
  side === "center" ? x + w / 2 : (side === "end") === rtl ? x : x + w;

/** One line at its anchor. */
function drawLine(
  words: string,
  x: number,
  base: number,
  size: number,
  { bold = false, serif, color, side }: DisplayFace & { color: string; side: Side },
  { rtl, hasGlyph, missing, emoji }: Pen,
): string {
  const line = emoji
    ? words
    : words
        .replace(EMOJI, (sign) => {
          if (!COLORED.test(sign) && hasGlyph(sign)) return sign;
          missing.add(sign);
          return "";
        })
        .trim();
  const width = textWidth(line || words, size, bold);
  // Joiners and the like show nothing, so no font needs them.
  const unknown = Array.from(line).filter(
    (char) => !hasGlyph(char) && !/\p{Default_Ignorable_Code_Point}/u.test(char),
  );
  for (const char of unknown) missing.add(char);
  const atLeft = (side === "end") === rtl;
  const share = side === "center" ? 0.5 : atLeft ? 0 : 1;
  if (!line || unknown.length)
    return `<rect x="${x - width * share}" y="${base - size * 0.7}" width="${width}" height="${size * 0.65}" rx="${size * 0.15}" fill="#${color}" opacity="0.5"/>`;
  const arabic = /\p{Script=Arabic}/u.test(line);
  const drawn = arabic ? size * (bold ? ARABIC.bold : ARABIC.regular) : size;
  const fonts = arabic ? ARABIC.fonts : serif && SERIF_FONTS;
  const fromRight = runsFromRight(line, rtl);
  const anchor =
    side === "center" ? ' text-anchor="middle"' : atLeft === fromRight ? ' text-anchor="end"' : "";
  return `<text x="${x}" y="${base}" font-size="${drawn}"${fonts ? ` font-family="${fonts}"` : ""}${serif ? ' font-style="italic"' : ""}${anchor}${bold ? ' font-weight="bold"' : ""}${fromRight ? ' direction="rtl"' : ""} fill="#${color}">${escapeXml(line)}</text>`;
}

function drawShape(shape: DeckShape, pen: Pen): string {
  const { rtl } = pen;
  const picture = shape.kind === "picture" ? pen.pictures[shape.name] : undefined;
  if (picture) {
    const { x, y, w, h } = pictureInBox(shape, picture);
    return `<image x="${x}" y="${y}" width="${w}" height="${h}" href="data:${picture.mimeType};base64,${Buffer.from(picture.bytes).toString("base64")}"/>`;
  }
  if (shape.kind === "rect" || shape.kind === "picture") {
    const color = shape.kind === "rect" ? shape.color : "9AA5B5";
    return `<rect x="${shape.x}" y="${shape.y}" width="${shape.w}" height="${shape.h}" fill="#${color}"/>`;
  }
  let out = "";
  if (shape.kind === "table") {
    let y = shape.y;
    for (const row of shape.rows) {
      let x = shape.x;
      for (const [column, cell] of row.cells.entries()) {
        const w = shape.colW[column]!;
        out += `<rect x="${x}" y="${y}" width="${w}" height="${row.h}" fill="#${cell.fill}"/>`;
        const top = (row.h - cell.lines.length * lineHeight(shape.size)) / 2;
        for (const [index, line] of cell.lines.entries())
          out += drawLine(
            line,
            anchorOf({ x: x + CELL_MARGIN.x, w: w - 2 * CELL_MARGIN.x }, cell.side, rtl),
            y + top + (index + BASELINE) * lineHeight(shape.size),
            shape.size,
            cell,
            pen,
          );
        x += w;
      }
      y += row.h;
    }
    return out;
  }
  const { size, paragraphs, marks, pitch } = shape;
  const indent = markIndent(size, marks, paragraphs.length);
  const inside = { x: rtl ? shape.x : shape.x + indent, w: shape.w - indent };
  const used =
    paragraphs.reduce((sum, { lines }) => sum + lines.length * pitch, 0) +
    (paragraphs.length - 1) * shape.gap;
  const spare = { top: 0, middle: 0.5, bottom: 1 }[shape.align] * (shape.h - used);
  let base = shape.y + spare + pitch * BASELINE;
  for (const [index, { lines, color = shape.color, side = shape.side }] of paragraphs.entries()) {
    const look = { ...shape, color, side };
    if (marks) {
      const mark = marks === "number" ? `${index + 1}.` : "•";
      out += drawLine(mark, anchorOf(shape, "start", rtl), base, size, look, pen);
    }
    for (const line of lines) {
      out += drawLine(line, anchorOf(inside, side, rtl), base, size, look, pen);
      base += pitch;
    }
    base += shape.gap;
  }
  return out;
}
