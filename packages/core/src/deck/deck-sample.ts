import { escapeXml } from "../plot/plot-spec.js";
import type { DeckShape, PlacedSlide } from "./deck.js";
import { SLIDE } from "./deck.js";
import { bulletIndent, lineHeight, paragraphGap, textWidth } from "./deck-text.js";

const GAP = 60;
/** Height of the row of names, which must be readable at the width of a phone. */
const NAME = 260;
// The server's font is wider than the file's Arial, so its letters are drawn smaller to keep the
// file's lines.
const SCALE = { regular: 0.86, bold: 0.82 };
// Scripts the server's only font can draw; a line with any other is drawn as a bar, not as
// broken squares.
const DRAWABLE =
  /^(?:(?![\u3000-\u303f\uff00-\uffef]|\p{Emoji_Presentation})[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Common}\p{Script=Inherited}])*$/u;

/** One picture with a column of slides for each style, under its name. */
export function deckSampleSvg(looks: { name: string; slides: PlacedSlide[] }[]): string {
  const width = looks.length * (SLIDE.w + GAP) + GAP;
  const height = NAME + looks[0]!.slides.length * (SLIDE.h + GAP);
  const drawn = looks.map(({ name, slides }, column) => {
    const x = GAP + column * (SLIDE.w + GAP);
    const under = slides.map(
      ({ background, rtl, shapes }, index) =>
        `<g transform="translate(${x} ${NAME + index * (SLIDE.h + GAP)})"><rect width="${SLIDE.w}" height="${SLIDE.h}" fill="#${background}" stroke="#D5D9E0"/>${shapes.map((shape) => drawShape(shape, rtl)).join("")}</g>`,
    );
    return `<text x="${x + SLIDE.w / 2}" y="${NAME - 80}" text-anchor="middle" font-size="150" font-weight="bold" fill="#1B2430">${escapeXml(name)}</text>${under.join("")}`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width / 2}" height="${height / 2}" viewBox="0 0 ${width} ${height}" font-family="DejaVu Sans, sans-serif">${drawn.join("")}</svg>`;
}

/** One line from its starting edge: the left one, or the right one for right-to-left slides. */
function drawLine(
  line: string,
  x: number,
  top: number,
  size: number,
  { bold, color }: { bold: boolean; color: string },
  rtl: boolean,
): string {
  const height = lineHeight(size);
  const width = textWidth(line, size, bold);
  if (!DRAWABLE.test(line))
    return `<rect x="${rtl ? x - width : x}" y="${top + height * 0.22}" width="${width}" height="${size * 0.65}" rx="${size * 0.15}" fill="#${color}" opacity="0.5"/>`;
  const scaled = size * (bold ? SCALE.bold : SCALE.regular);
  return `<text x="${x}" y="${top + height * 0.78}" font-size="${scaled}"${bold ? ' font-weight="bold"' : ""}${rtl ? ' direction="rtl"' : ""} fill="#${color}">${escapeXml(line)}</text>`;
}

function drawShape(shape: DeckShape, rtl: boolean): string {
  if (shape.kind !== "text") {
    const color = shape.kind === "rect" ? shape.color : "9AA5B5";
    return `<rect x="${shape.x}" y="${shape.y}" width="${shape.w}" height="${shape.h}" fill="#${color}"/>`;
  }
  const { size, paragraphs, bulleted } = shape;
  const start = rtl ? shape.x + shape.w : shape.x;
  const indent = bulleted ? bulletIndent(size) * (rtl ? -1 : 1) : 0;
  const used =
    paragraphs.reduce((sum, { lines }) => sum + lines.length * lineHeight(size), 0) +
    (paragraphs.length - 1) * paragraphGap(size);
  const spare = { top: 0, middle: 0.5, bottom: 1 }[shape.align] * (shape.h - used);
  let y = shape.y + spare;
  let out = "";
  for (const { lines } of paragraphs) {
    if (bulleted) out += drawLine("•", start, y, size, shape, rtl);
    for (const line of lines) {
      out += drawLine(line, start + indent, y, size, shape, rtl);
      y += lineHeight(size);
    }
    y += paragraphGap(size);
  }
  return out;
}
