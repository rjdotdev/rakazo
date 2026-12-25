import type { Deck } from "@rakazo/contracts/deck";
import { DeckSlidesSchema } from "@rakazo/contracts/deck";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { DeckShape } from "./deck.js";
import { placeDeck } from "./deck.js";
import { readDeckFile, writeDeckFile } from "./deck-file.js";
import { deckSampleSvg } from "./deck-sample.js";
import { lineHeight, paragraphGap } from "./deck-text.js";

const place = (...slides: Deck["slides"]) => placeDeck({ style: "Clean", slides });
const bullets = (text: string, count = 5): Deck["slides"][number] => ({
  layout: "bullets",
  title: "Plan",
  bullets: Array.from({ length: count }, () => text),
});
const textShapes = (shapes: DeckShape[]) =>
  shapes.flatMap((shape) => (shape.kind === "text" ? [shape] : []));

describe("placeDeck", () => {
  it.each([
    ["Latin", "Revenue grew faster than planned "],
    ["Chinese", "收入增长快于计划，因为客户提前续约。"],
  ])("shrinks %s text to fit its box, then refuses it by slide and part", (_, phrase) => {
    const sizes: number[] = [];
    for (let repeat = 1; ; repeat += 1) {
      const { slides, problems } = place(
        { layout: "title", title: "Q3" },
        bullets(phrase.repeat(repeat)),
      );
      if (problems.length) {
        expect(problems).toEqual([
          expect.stringMatching(
            /^Slide 2: the bullet list does not fit; only the first 4 of its 5 bullets fit/,
          ),
        ]);
        break;
      }
      const body = textShapes(slides[1]!.shapes)[1]!;
      const lines = body.paragraphs.flatMap((paragraph) => paragraph.lines).length;
      expect(lines * lineHeight(body.size) + 4 * paragraphGap(body.size)).toBeLessThanOrEqual(
        body.h,
      );
      sizes.push(body.size);
    }
    expect([sizes[0], sizes.at(-1)]).toEqual([28, 16]);
    expect(sizes).toEqual(sizes.toSorted((a, b) => b - a));
  });

  it("shows slides with about as much text in one size, and short ones larger", () => {
    const sentence = "Open and close on time, or tell the team lead as early as you can.";
    const sizes = (...deck: Deck["slides"]) =>
      place(...deck).slides.map(({ shapes }) => textShapes(shapes)[1]!.size);
    const [some, more, most] = [bullets(sentence, 4), bullets(sentence, 7), bullets(sentence, 9)];
    expect([sizes(some), sizes(more), sizes(most)]).toEqual([[28], [24], [22]]);
    expect(sizes(some, more, most)).toEqual([24, 24, 22]);
  });

  it("says how much would fit, and where the rest can go", () => {
    const table = (count: number): Deck["slides"][number] => ({
      layout: "table",
      title: "Cost",
      rows: Array.from({ length: count }, () => ["Soil", "40"]),
    });
    const list = (count: number) => ({
      layout: "bullets" as const,
      title: "Why",
      bullets: Array<string>(count).fill("Open"),
    });
    expect(place(list(12), { ...list(12), right: list(12).bullets }, table(13)).problems).toEqual(
      [],
    );
    expect(place(list(45), { ...list(5), right: list(13).bullets }, table(14)).problems).toEqual([
      expect.stringMatching(/the bullet list .* first 12 of its 45 bullets fit.* right \(/),
      expect.stringMatching(/the right column .* first 12 of its 13 bullets fit.* another slide/),
      expect.stringMatching(/the table .* 13 rows fit/),
    ]);
    expect(place(bullets("Open and close on time. ".repeat(80), 1)).problems).toEqual([
      expect.stringMatching(/it takes \d+ lines and 17 fit/),
    ]);
  });

  it("shows tables with about as much text in one size", () => {
    const table = (cell: string, count: number): Deck["slides"][number] => ({
      layout: "table",
      title: "Cost",
      rows: Array.from({ length: count }, () => [cell, "40"]),
    });
    const sizes = (...deck: Deck["slides"]) =>
      place(...deck).slides.flatMap(({ shapes }) =>
        shapes.flatMap((shape) => (shape.kind === "table" ? [shape.size] : [])),
      );
    const [small, more, full] = [table("Soil", 3), table("Soil", 11), table("Soil", 13)];
    expect([sizes(small), sizes(more), sizes(full)]).toEqual([[20], [16], [12]]);
    expect(sizes(small, more, full)).toEqual([16, 16, 12]);
  });

  it("counts a Korean syllable once", () => {
    const title = "2027년 상반기 신제품 출시 전략 및 마케팅 계획";
    expect(place({ layout: "title", title }).problems).toEqual([]);
  });

  it("refuses a single word wider than its box", () => {
    expect(place(bullets("x".repeat(200), 1)).problems).toEqual([
      expect.stringContaining("one word is wider than its box"),
    ]);
    expect(
      place({
        layout: "table",
        title: "T",
        rows: [
          ["a", "b"],
          ["y".repeat(120), "c"],
        ],
      }).problems,
    ).toEqual([expect.stringContaining("the table does not fit")]);
  });
});

describe("deck file", () => {
  const picture = {
    mimeType: "image/png" as const,
    bytes: Uint8Array.of(1, 2, 3),
    width: 4,
    height: 3,
  };
  const deck: Deck = {
    style: "Bold",
    slides: DeckSlidesSchema.parse([
      { layout: "title", title: 'R&D <plan>\u0000\n ]]> "2027"' },
      { layout: "picture", title: "Site", picture: "map" },
      {
        layout: "table",
        title: "Cost",
        rows: [
          ["Item", "Price"],
          ["Soil", "40"],
          ["Pots", "12"],
        ],
      },
    ]),
  };
  const write = () => writeDeckFile("Plan", deck, placeDeck(deck).slides, { map: picture });

  it("gives back the slides and pictures it was made from", async () => {
    expect(readDeckFile(await write())).toEqual({
      deck,
      pictures: { map: { mimeType: "image/png", bytes: picture.bytes } },
    });
  });

  it("gives table rows their own color, apart from the header's", async () => {
    const xml = strFromU8(unzipSync(await write())["ppt/slides/slide3.xml"]!);
    const color = (text: string) =>
      new RegExp(
        `<a:rPr[^>]*><a:solidFill><a:srgbClr val="(\\w+)"/>(?:(?!<a:t>).)*<a:t>${text}<`,
      ).exec(xml)?.[1];
    expect([color("Item"), color("Soil"), color("Pots")]).toEqual(["141B34", "FFFFFF", "FFFFFF"]);
  });

  it("names the product as its author", async () => {
    const parts = unzipSync(await write());
    const properties = ["core", "app"].map((name) => strFromU8(parts[`docProps/${name}.xml`]!));
    expect(properties[0]).toMatch(/creator>Rakazo<.*lastModifiedBy>Rakazo</s);
    expect(properties.join("")).not.toContain("PptxGenJS");
  });

  it("reads nothing from a file changed outside make_deck", async () => {
    const parts = unzipSync(await write());
    const slide = "ppt/slides/slide3.xml";
    const edited = strToU8(strFromU8(parts[slide]!).replace("Soil", "Loam"));
    expect(readDeckFile(zipSync({ ...parts, [slide]: edited }))).toBeUndefined();
  });

  it("reads nothing from another file or an oversized data part", async () => {
    const parts = unzipSync(await write());
    const { "customXml/item1.xml": data, ...others } = parts;
    expect(readDeckFile(zipSync(others))).toBeUndefined();
    expect(readDeckFile(strToU8("not a zip"))).toBeUndefined();
    const padded = strFromU8(data!).replace("?>", `${" ".repeat(51 * 1024 * 1024)}?>`);
    expect(
      readDeckFile(zipSync({ ...parts, "customXml/item1.xml": strToU8(padded) })),
    ).toBeUndefined();
  });
});

it("draws a sample's text, or a bar where the server's font has no letters", () => {
  const { slides } = place(
    { layout: "title", title: "Garden & план 👩🏽‍💻❤️", text: "屋上庭園" },
    { layout: "bullets", title: "Plan", bullets: ["ग्राहक", "🎈"] },
  );
  const svg = deckSampleSvg(slides, "Clean");
  expect(svg).toContain(">Garden &amp; план<");
  expect(svg).not.toContain("屋");
  // Marks take no width: four letters at 28 points.
  expect(svg).toMatch(/width="112" [^>]*opacity="0.5"/);
  expect(svg.match(/opacity/g)).toHaveLength(3);
  expect(deckSampleSvg(slides, "Clean", (char) => char !== "屋")).toContain(">ग्राहक<");
  // Mobile crops pictures of other proportions.
  expect(svg).toContain('width="960" height="1440"');
});

it("draws a given picture in a sample, and a box for one not given yet", () => {
  const { slides } = place({ layout: "picture", title: "Site", picture: "map" });
  const picture = { mimeType: "image/png" as const, bytes: Uint8Array.of(1), width: 4, height: 3 };
  const given = deckSampleSvg(slides, "Clean", undefined, { map: picture });
  expect(given).toContain('width="464" height="348" href="data:image/png;base64,AQ=="');
  expect(deckSampleSvg(slides, "Clean")).not.toContain("<image");
});

it("writes and draws a deck mostly in Hebrew or Arabic from the right", async () => {
  const deck: Deck = {
    style: "Clean",
    slides: [
      { layout: "bullets", title: "CRM", bullets: ["הגג של הבניין ריק."], right: ["CRM"] },
      {
        layout: "table",
        title: "עלות",
        rows: [
          ["פריט", "מחיר"],
          ["אדמה", "600"],
        ],
      },
    ],
  };
  const { slides } = placeDeck(deck);
  const [first, second] = textShapes(slides[0]!.shapes).slice(1);
  expect(first!.x).toBeGreaterThan(second!.x);
  const svg = deckSampleSvg(slides, "Clean");
  expect(svg.match(/direction="rtl"/g)).toHaveLength(10);
  expect(svg.indexOf("מחיר")).toBeLessThan(svg.indexOf("פריט"));
  const file = unzipSync(await writeDeckFile("Plan", deck, slides, {}));
  const [text, table] = [1, 2].map((n) => strFromU8(file[`ppt/slides/slide${n}.xml`]!));
  expect(text!.match(/<a:pPr rtl="1" {2}algn="r"/g)).toHaveLength(3);
  expect(table!.indexOf("מחיר")).toBeLessThan(table!.indexOf("פריט"));

  const oneWord = place(bullets("Revenue grew"), { ...bullets("Costs fell"), title: "תוכנית" });
  expect(oneWord.slides.map(({ rtl }) => rtl)).toEqual([false, false]);
});
