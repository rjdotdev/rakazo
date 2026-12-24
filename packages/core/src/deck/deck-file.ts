import type { Deck } from "@rakazo/contracts/deck";
import { DeckSchema } from "@rakazo/contracts/deck";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { PlacedSlide } from "./deck.js";
import { CELL_MARGIN, SLIDE } from "./deck.js";
import { bulletIndent, lineHeight, paragraphGap } from "./deck-text.js";

export type DeckPicture = {
  mimeType: "image/jpeg" | "image/png";
  bytes: Uint8Array;
  width: number;
  height: number;
};

const DATA_PART = "customXml/item1.xml";
const PRESENTATION = "ppt/presentation.xml";
const RELATIONSHIPS = "ppt/_rels/presentation.xml.rels";
const slideRels = (index: number) => `ppt/slides/_rels/slide${index + 1}.xml.rels`;
const DATA_MAX_BYTES = 2 * 1024 * 1024;
const PICTURES_MAX_BYTES = 50 * 1024 * 1024;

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
  for (const { background, shapes } of placed) {
    const slide = file.addSlide();
    slide.background = { color: background };
    for (const shape of shapes) {
      const box = { x: shape.x / 72, y: shape.y / 72, w: shape.w / 72, h: shape.h / 72 };
      if (shape.kind === "rect") {
        slide.addShape("rect", { ...box, fill: { color: shape.color } });
      } else if (shape.kind === "picture") {
        const picture = pictures[shape.name]!;
        const scale = Math.min(box.w / picture.width, box.h / picture.height);
        const w = picture.width * scale;
        const h = picture.height * scale;
        slide.addImage({
          data: `${picture.mimeType};base64,${toBase64(picture.bytes)}`,
          altText: shape.name,
          x: box.x + (box.w - w) / 2,
          y: box.y + (box.h - h) / 2,
          w,
          h,
        });
      } else if (shape.kind === "table") {
        const { x: side, y: top } = CELL_MARGIN;
        // The package writes this to the cell's paragraphs without typing it, and changes the object.
        const spacing = (): object => ({ lineSpacing: lineHeight(shape.size) });
        slide.addTable(
          shape.rows.map(({ cells }) =>
            cells.map(({ text, bold, color, fill }) => ({
              text: [{ text, options: spacing() }],
              options: { bold, color, fill: { color: fill }, margin: [top, side, top, side] },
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
            valign: "top",
          },
        );
      } else {
        slide.addText(
          shape.paragraphs.map(({ text }, index) => ({
            text,
            options: {
              breakLine: index < shape.paragraphs.length - 1,
              lineSpacing: lineHeight(shape.size),
              paraSpaceAfter: index < shape.paragraphs.length - 1 ? paragraphGap(shape.size) : 0,
              ...(shape.bulleted ? { bullet: { indent: bulletIndent(shape.size) } } : {}),
            },
          })),
          {
            ...box,
            margin: 0,
            fontFace: "Arial",
            fontSize: shape.size,
            bold: shape.bold,
            color: shape.color,
            align: "left",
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
  parts[DATA_PART] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><deck xmlns="urn:rakazo:deck">${data}</deck>`,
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
  return zipSync(parts);
}

/** The deck a file made by writeDeckFile holds, with its pictures; undefined for any other file. */
export function readDeckFile(
  bytes: Uint8Array,
): { deck: Deck; pictures: Record<string, Pick<DeckPicture, "mimeType" | "bytes">> } | undefined {
  // Anyone can upload a zip, so only the parts read here are unpacked, up to a limit.
  const read = (wanted: (name: string) => boolean, maxBytes: number) => {
    let left = maxBytes;
    return unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        if (!wanted(name)) return false;
        left -= originalSize;
        return left >= 0;
      },
    });
  };
  try {
    const text = read((name) => name === DATA_PART, DATA_MAX_BYTES)[DATA_PART];
    const json =
      text && /^<\?xml[^>]*><deck xmlns="urn:rakazo:deck">([^<]*)<\/deck>$/.exec(strFromU8(text));
    if (!json) return undefined;
    const deck = DeckSchema.parse(JSON.parse(json[1]!));
    const rels = read(
      (name) => /^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(name),
      DATA_MAX_BYTES,
    );
    const media = new Map<string, string>();
    for (const [index, slide] of deck.slides.entries()) {
      if (slide.layout !== "picture") continue;
      const rel = rels[slideRels(index)];
      const target = rel && /"\.\.\/(media\/[^"]+\.(?:png|jpe?g))"/.exec(strFromU8(rel))?.[1];
      if (target) media.set(slide.picture, `ppt/${target}`);
    }
    const paths = new Set(media.values());
    const files = read((name) => paths.has(name), PICTURES_MAX_BYTES);
    return {
      deck,
      pictures: Object.fromEntries(
        [...media].flatMap(([name, path]) =>
          files[path]
            ? [
                [
                  name,
                  {
                    mimeType: path.endsWith("png") ? "image/png" : "image/jpeg",
                    bytes: files[path],
                  },
                ],
              ]
            : [],
        ),
      ),
    };
  } catch {
    return undefined;
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 32_768)
    binary += String.fromCharCode(...bytes.subarray(start, start + 32_768));
  return btoa(binary);
}
