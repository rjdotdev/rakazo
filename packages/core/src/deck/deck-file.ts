import type { Deck } from "@rakazo/contracts/deck";
import { DeckSchema } from "@rakazo/contracts/deck";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { crc32 } from "../agent-import/archive.js";
import type { PlacedSlide, Side } from "./deck-shapes.js";
import { CELL_MARGIN, pictureInBox, SLIDE } from "./deck-shapes.js";
import { lineHeight, markIndent, runsFromRight } from "./deck-text.js";

export type DeckPicture = {
  mimeType: "image/jpeg" | "image/png";
  bytes: Uint8Array;
  width: number;
  height: number;
};

const DATA_PART = "customXml/item1.xml";
const PRESENTATION = "ppt/presentation.xml";
const RELATIONSHIPS = "ppt/_rels/presentation.xml.rels";
const UNPACKED_MAX_BYTES = 50 * 1024 * 1024;

/** The PowerPoint file, with the deck itself kept in a data part so a later change starts from it. */
export async function writeDeckFile(
  title: string,
  deck: Deck,
  placed: PlacedSlide[],
  pictures: Record<string, DeckPicture>,
): Promise<Uint8Array> {
  // The package types its ES module as if it were CommonJS, so the type is given here.
  const writer: unknown = (await import("pptxgenjs")).default;
  const file = new (writer as typeof import("pptxgenjs").default)();
  file.defineLayout({ name: "deck", width: SLIDE.w / 72, height: SLIDE.h / 72 });
  file.layout = "deck";
  file.title = title;
  file.subject = title;
  file.author = "Rakazo";
  file.company = "Rakazo";
  for (const [index, { background, rtl, shapes }] of placed.entries()) {
    const slide = file.addSlide();
    const { notes } = deck.slides[index]!;
    if (notes) slide.addNotes(notes);
    slide.background = { color: background };
    const align = (side: Side) =>
      side === "center" ? side : (side === "end") === rtl ? "left" : "right";
    for (const shape of shapes) {
      const box = { x: shape.x / 72, y: shape.y / 72, w: shape.w / 72, h: shape.h / 72 };
      if (shape.kind === "rect") {
        slide.addShape("rect", { ...box, fill: { color: shape.color } });
      } else if (shape.kind === "picture") {
        const picture = pictures[shape.name]!;
        const { x, y, w, h } = pictureInBox(shape, picture);
        slide.addImage({
          data: `${picture.mimeType};base64,${Buffer.from(picture.bytes).toString("base64")}`,
          altText: shape.name,
          ...{ x: x / 72, y: y / 72, w: w / 72, h: h / 72 },
        });
      } else if (shape.kind === "table") {
        const { x: side, y: top } = CELL_MARGIN;
        // The package writes this to the cell's paragraphs without typing it, and changes the object.
        const spacing = (text: string): object => ({
          lineSpacing: lineHeight(shape.size),
          rtlMode: runsFromRight(text, rtl),
        });
        slide.addTable(
          shape.rows.map(({ cells }) =>
            cells.map(({ text, bold, color, fill, side: edge }) => ({
              text: [{ text, options: spacing(text) }],
              options: {
                ...{ bold, color, fill: { color: fill }, align: align(edge) },
                margin: [top, side, top, side],
              },
            })),
          ),
          {
            x: box.x,
            y: box.y,
            w: box.w,
            colW: shape.colW.map((w) => w / 72),
            rowH: shape.rows.map((row) => row.h / 72),
            fontFace: "Arial",
            fontSize: shape.size,
            valign: "middle",
          },
        );
      } else {
        slide.addText(
          shape.paragraphs.flatMap(
            ({ text, lines, color = shape.color, side = shape.side }, index) => {
              const last = index === shape.paragraphs.length - 1;
              const indent = markIndent(shape.size, shape.marks, shape.paragraphs.length);
              return (shape.broken ? lines : [text]).map((text, line, { length }) => ({
                text,
                options: {
                  softBreakBefore: line > 0,
                  breakLine: line === length - 1 && !last,
                  rtlMode: shape.marks ? rtl : runsFromRight(text, rtl),
                  color,
                  align: align(side),
                  lineSpacing: shape.pitch,
                  paraSpaceAfter: last ? 0 : shape.gap,
                  ...(shape.marks && {
                    bullet: {
                      indent,
                      ...(shape.marks === "number" && { type: "number" as const }),
                    },
                  }),
                },
              }));
            },
          ),
          {
            ...box,
            margin: 0,
            fontFace: shape.serif ? "Times New Roman" : "Arial",
            fontSize: shape.size,
            bold: shape.bold,
            italic: shape.serif,
            valign: shape.align,
          },
        );
      }
    }
  }
  const parts = unzipSync(
    new Uint8Array((await file.write({ outputType: "arraybuffer" })) as ArrayBuffer),
  );
  // JSON's own escapes keep the text free of XML's special characters.
  const data = JSON.stringify(deck).replace(
    /[<>&]/g,
    (char) => `\\u00${char.charCodeAt(0).toString(16)}`,
  );
  parts[RELATIONSHIPS] = strToU8(
    strFromU8(parts[RELATIONSHIPS]!).replace(
      "</Relationships>",
      `<Relationship Id="rIdDeck" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../${DATA_PART}"/></Relationships>`,
    ),
  );
  // The package writes these two lists in the reverse of the order the format requires.
  parts[PRESENTATION] = strToU8(
    strFromU8(parts[PRESENTATION]!).replace(
      /(<p:sldIdLst>.*<\/p:sldIdLst>)\s*(<p:notesMasterIdLst>.*<\/p:notesMasterIdLst>)/s,
      "$2$1",
    ),
  );
  parts[DATA_PART] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><deck xmlns="urn:rakazo:deck" checksum="${checksum(parts, data)}">${data}</deck>`,
  );
  return zipSync(parts);
}

/** The deck a file made by writeDeckFile holds, with its pictures; undefined for any other file. */
export function readDeckFile(
  bytes: Uint8Array,
): { deck: Deck; pictures: Record<string, Pick<DeckPicture, "mimeType" | "bytes">> } | undefined {
  try {
    // Anyone can upload a zip, so no more than a limit is unpacked.
    let left = UNPACKED_MAX_BYTES;
    const parts = unzipSync(bytes, {
      filter: ({ originalSize }) => {
        left -= originalSize;
        return left >= 0;
      },
    });
    const [, saved, data] =
      /^<\?xml[^>]*><deck xmlns="urn:rakazo:deck" checksum="(\w+)">([^<]*)<\/deck>$/.exec(
        strFromU8(parts[DATA_PART]!),
      )!;
    // Edits made outside make_deck are not in the data, and would be lost with the next change.
    if (saved !== checksum(parts, data!)) return undefined;
    const deck = DeckSchema.parse(JSON.parse(data!));
    const pictures: Record<string, Pick<DeckPicture, "mimeType" | "bytes">> = {};
    for (const [index, slide] of deck.slides.entries()) {
      if (slide.layout !== "picture") continue;
      const rel = strFromU8(parts[`ppt/slides/_rels/slide${index + 1}.xml.rels`]!);
      const path = `ppt/${/"\.\.\/(media\/[^"]+\.(?:png|jpe?g))"/.exec(rel)![1]}`;
      pictures[slide.picture] = {
        mimeType: path.endsWith("png") ? "image/png" : "image/jpeg",
        bytes: parts[path]!,
      };
    }
    return { deck, pictures };
  } catch {
    return undefined;
  }
}

/** A checksum of the whole file apart from the data part, which holds it. */
function checksum(parts: Record<string, Uint8Array>, data: string): string {
  let sums = data;
  for (const [name, bytes] of Object.entries(parts))
    if (name !== DATA_PART) sums += `${name} ${crc32(bytes)}`;
  return crc32(strToU8(sums)).toString(16);
}
