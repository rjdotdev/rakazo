import type { DeckShape, PlacedSlide } from "./deck.js";
import { CELL_MARGIN, SLIDE } from "./deck.js";
import { bulletIndent, lineHeight, paragraphGap } from "./deck-text.js";

const GAP = 24;
const CAPTION = 72;
// The server's font is wider than the file's Arial, so its letters are drawn smaller to keep the
// file's lines.
const SCALE = { regular: 0.86, bold: 0.82 };
// Scripts the server's only font can draw; a line with any other is drawn as a bar, not as
// broken squares.
const DRAWABLE =
  /^(?:(?![\u3000-\u303f\uff00-\uffef]|\p{Emoji_Presentation})[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Common}\p{Script=Inherited}])*$/u;

const escapeXml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** One style's sample as an SVG: the slides under each other, with the style's name below. */
export function deckSampleSvg(slides: PlacedSlide[], name: string): string {
  const height = slides.length * (SLIDE.h + GAP) + CAPTION;
  const drawn = slides.map(
    ({ background, shapes }, index) =>
      `<g transform="translate(0 ${index * (SLIDE.h + GAP)})"><rect width="${SLIDE.w}" height="${SLIDE.h}" fill="#${background}" stroke="#D5D9E0"/>${shapes.map(drawShape).join("")}</g>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SLIDE.w}" height="${height}" font-family="DejaVu Sans, sans-serif">${drawn.join("")}<text x="${SLIDE.w / 2}" y="${height - 24}" text-anchor="middle" font-size="36" font-weight="bold" fill="#1B2430">${escapeXml(name)}</text></svg>`;
}

function drawLine(
  line: string,
  x: number,
  top: number,
  size: number,
  { bold, color }: { bold: boolean; color: string },
): string {
  const height = lineHeight(size);
  if (!DRAWABLE.test(line))
    return `<rect x="${x}" y="${top + height * 0.22}" width="${Array.from(line).length * size}" height="${size * 0.65}" rx="${size * 0.15}" fill="#${color}" opacity="0.5"/>`;
  const scaled = size * (bold ? SCALE.bold : SCALE.regular);
  return `<text x="${x}" y="${top + height * 0.78}" font-size="${scaled}"${bold ? ' font-weight="bold"' : ""} fill="#${color}">${escapeXml(line)}</text>`;
}

function drawShape(shape: DeckShape): string {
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
        for (const [index, line] of cell.lines.entries())
          out += drawLine(
            line,
            x + CELL_MARGIN.x,
            y + CELL_MARGIN.y + index * lineHeight(shape.size),
            shape.size,
            cell,
          );
        x += w;
      }
      y += row.h;
    }
    return out;
  }
  const { size, paragraphs, bulleted } = shape;
  const indent = bulleted ? bulletIndent(size) : 0;
  const used =
    paragraphs.reduce((sum, { lines }) => sum + lines.length * lineHeight(size), 0) +
    (paragraphs.length - 1) * paragraphGap(size);
  const spare = { top: 0, middle: 0.5, bottom: 1 }[shape.align] * (shape.h - used);
  let y = shape.y + spare;
  for (const { lines } of paragraphs) {
    if (bulleted) out += drawLine("•", shape.x, y, size, shape);
    for (const line of lines) {
      out += drawLine(line, shape.x + indent, y, size, shape);
      y += lineHeight(size);
    }
    y += paragraphGap(size);
  }
  return out;
}
