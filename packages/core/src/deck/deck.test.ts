import type { Deck } from "@rakazo/contracts/deck";
import { DECK_STYLES, DeckColorsSchema, DeckSlidesSchema } from "@rakazo/contracts/deck";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { placeDeck } from "./deck.js";
import { readDeckFile, writeDeckFile } from "./deck-file.js";
import { deckSampleSvg } from "./deck-sample.js";
import type { DeckShape } from "./deck-shapes.js";
import { pictureInBox } from "./deck-shapes.js";
import { lineHeight, paragraphGap, textWidth, wrapText } from "./deck-text.js";

const sampleSvg = (...args: Parameters<typeof deckSampleSvg>) => deckSampleSvg(...args).svg;
const place = (...slides: Deck["slides"]) => placeDeck({ style: "Clean", slides });
const bullets = (
  text: string,
  count = 5,
): Extract<Deck["slides"][number], { layout: "bullets" }> => ({
  layout: "bullets",
  title: "Plan",
  bullets: Array.from({ length: count }, () => text),
});
const table = (header: string, cell: string, count: number): Deck["slides"][number] => ({
  layout: "table",
  title: "Cost",
  rows: [[header, "Price"], ...Array.from({ length: count - 1 }, () => [cell, "40"])],
});
const tableShapes = (shapes: DeckShape[]) =>
  shapes.flatMap((shape) => (shape.kind === "table" ? [shape] : []));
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
    const [some, more, most] = [
      bullets("Open and close on time", 5),
      bullets(sentence, 7),
      bullets(sentence, 9),
    ];
    expect([sizes(some), sizes(more), sizes(most)]).toEqual([[28], [24], [22]]);
    expect(sizes(some, more, most)).toEqual([24, 24, 22]);
  });

  it("says how much would fit, and where the rest can go", () => {
    const list = (count: number) => ({
      layout: "bullets" as const,
      title: "Why",
      bullets: Array<string>(count).fill("Open"),
    });
    const full = [list(12), { ...list(12), right: list(12).bullets }, table("Item", "Soil", 11)];
    expect(DeckSlidesSchema.safeParse(full).success).toBe(true);
    expect(place(...full).problems).toEqual([]);
    const over = [{ ...list(13), right: list(13).bullets }, table("Item", "Soil", 12)];
    expect(DeckSlidesSchema.safeParse(over).error?.issues.map(({ message }) => message)).toEqual([
      expect.stringMatching(/At most 12 bullets fit; use right \(/),
      expect.stringMatching(/At most 12 bullets fit; use right \(/),
      expect.stringMatching(/At most 11 rows fit, header included; continue on another slide/),
    ]);
    const long = Array<string>(12).fill("Open and close on time. ".repeat(6));
    const cells = table("Item", "Open and close on time. ".repeat(8), 11);
    expect(
      place({ ...list(1), bullets: long }, { ...list(5), right: long }, cells).problems,
    ).toEqual([
      expect.stringMatching(/the bullet list .* first \d+ of its 12 bullets fit.* right \(/),
      expect.stringMatching(/the right column .* first \d+ of its 12 bullets fit.* another slide/),
      expect.stringMatching(/the table .* 11 rows fit/),
    ]);
    expect(place(bullets("Open and close on time. ".repeat(80), 1)).problems).toEqual([
      expect.stringMatching(/it takes \d+ lines and 17 fit/),
    ]);
  });

  it("shows tables with about as much text in one size", () => {
    const sizes = (...deck: Deck["slides"]) =>
      place(...deck).slides.flatMap(({ shapes }) => tableShapes(shapes).map(({ size }) => size));
    const [small, more] = [table("Item", "Soil", 3), table("Part", "Soil", 11)];
    const full = table("Task", "Open and close on time. ".repeat(4), 9);
    expect([sizes(small), sizes(more), sizes(full)]).toEqual([[24], [16], [12]]);
    expect(sizes(small, more, full)).toEqual([24, 16, 12]);
    const wider = table("Size", "Soil", 9);
    expect([sizes(wider), sizes(small, wider)]).toEqual([[22], [22, 22]]);
  });

  it("shows a table split over two slides in one size and with the same columns", () => {
    const long = "Tool with a long name on the shelf";
    const { slides } = place(table("Item", "Tool", 11), table("Item", long, 3));
    const [first, second] = slides.flatMap(({ shapes }) => tableShapes(shapes));
    expect([first!.size, first!.colW]).toEqual([second!.size, second!.colW]);
    const [alone] = place(table("Item", "Tool", 11)).slides.flatMap(({ shapes }) =>
      tableShapes(shapes),
    );
    expect(alone!.colW).not.toEqual(first!.colW);
  });

  it.each([1, 2, 3, 4])("spreads %i short points over a column without marks", (count) => {
    const { slides } = place({
      layout: "bullets",
      title: "Plan",
      bullets: Array<string>(count).fill("Open on time"),
      right: ["Tell the lead"],
    });
    const texts = textShapes(slides[0]!.shapes).slice(1);
    expect(texts.map(({ marks, size }) => [marks, size])).toEqual(
      Array(count + 1).fill([undefined, 33]),
    );
    const left = texts.slice(0, count);
    for (const [index, box] of left.slice(1).entries())
      expect(box.y).toBeGreaterThan(left[index]!.y + left[index]!.h);
    expect(texts[count]!.y).toBe(left[0]!.y);
    expect(texts[count]!.x).toBeGreaterThan(left[0]!.x + left[0]!.w);
  });

  it("gives a few points one size over the deck, and keeps more or longer bullets a list", () => {
    const some = bullets("Open and close on time, or tell the lead", 4);
    const { slides } = place(
      bullets("Open", 2),
      some,
      bullets("Open", 5),
      bullets("Open. ".repeat(60), 2),
    );
    const texts = slides.map(({ shapes }) => textShapes(shapes)[1]!);
    expect(texts.map(({ marks }) => marks)).toEqual([undefined, undefined, "bullet", "bullet"]);
    expect(texts[0]!.size).toBe(texts[1]!.size);
    expect(
      place(bullets("Open", 2)).slides.map(({ shapes }) => textShapes(shapes)[1]!.size),
    ).toEqual([44]);
  });

  it.each(DECK_STYLES)("keeps every word on the slide, however long, in %s", (style) => {
    const text = (length: number) =>
      "Plan the garden with care ".repeat(20).slice(0, length).trim();
    for (const length of [4, 30, 60, 90]) {
      const [title, words] = [text(length), text(Math.min(length * 2, 300))];
      const slides: Deck["slides"] = [
        { layout: "title", title, text: words },
        { layout: "title", title },
        { layout: "section", title, text: words },
        { layout: "picture", title, picture: "map" },
        { layout: "picture", title, picture: "map", bullets: [words] },
        ...[1, 2, 4, 5].map((count) => ({ ...bullets(words, count), title })),
        { layout: "bullets", title, bullets: [words, words], ordered: true },
        {
          ...{ layout: "bullets", title, bullets: [words], right: [words, words] },
          headings: [text(8), text(20)],
        },
      ];
      const placed = placeDeck({ style, slides });
      expect(placed.problems).toEqual([]);
      for (const [index, { shapes }] of placed.slides.entries()) {
        const { notes: _, layout: __, picture: ___, ...given } = { picture: "", ...slides[index]! };
        const drawn = textShapes(shapes).flatMap((shape) => {
          const lines = shape.paragraphs.flatMap((paragraph) => paragraph.lines);
          const height = lines.length * shape.pitch + (shape.paragraphs.length - 1) * shape.gap;
          expect(height).toBeLessThanOrEqual(shape.h + 0.01);
          expect(shape.y).toBeGreaterThanOrEqual(0);
          expect(shape.y + shape.h).toBeLessThanOrEqual(540);
          return lines;
        });
        const letters = drawn.join("").replaceAll(" ", "");
        for (const part of Object.values(given).flat())
          if (typeof part === "string") expect(letters).toContain(part.replaceAll(" ", ""));
      }
    }
  });

  it("numbers only ordered points, large ones and those of a long list", () => {
    const list = (count: number, ordered?: true) => ({ ...bullets("Open", count), ordered });
    const long = { ...bullets("Open the garden ".repeat(9), 5), ordered: true as const };
    const { slides } = place(list(3), list(3, true), list(5), long);
    const texts = slides.map(({ shapes }) => textShapes(shapes).slice(1));
    const words = texts.map((shapes) => shapes.map(({ paragraphs }) => paragraphs[0]!.text));
    expect(words[0]).toEqual(["Open", "Open", "Open"]);
    expect(words[1]).toEqual(["01", "Open", "02", "Open", "03", "Open"]);
    expect([texts[2]![0]!.marks, texts[3]![0]!.marks]).toEqual(["bullet", "number"]);
  });

  it.each(DECK_STYLES)(
    "puts many ordered points in two columns, read down the first: %s",
    (style) => {
      const points = Array.from({ length: 11 }, (_, index) => `Step ${"abcdefghijk"[index]}`);
      const slide = { ...bullets("Open"), bullets: points, ordered: true } as const;
      const { slides, problems } = placeDeck({ style, slides: [slide] });
      expect(problems).toEqual([]);
      const shapes = textShapes(slides[0]!.shapes).slice(1);
      const at = (text: string) => shapes.find(({ paragraphs }) => paragraphs[0]!.text === text)!;
      expect(shapes.map(({ paragraphs }) => paragraphs[0]!.text)).toEqual(
        points.flatMap((point, index) => [
          style === "Warm" ? `${index + 1}.` : String(index + 1).padStart(2, "0"),
          point,
        ]),
      );
      expect(at("Step g").x).toBeGreaterThan(at("Step f").x);
      expect([at("Step g").y, at("Step f").x]).toEqual([at("Step a").y, at("Step a").x]);
    },
  );

  it("takes labels for two columns only, and numbers for one", () => {
    const wrong = [
      { ...bullets("Open"), headings: ["East", "West"] },
      { ...bullets("Open"), right: ["Close"], ordered: true },
    ];
    expect(DeckSlidesSchema.safeParse(wrong).error?.issues.map(({ message }) => message)).toEqual([
      expect.stringMatching(/add right/),
      expect.stringMatching(/use one column/),
    ]);
    const compare = { ...bullets("Open", 2), right: ["Close"] };
    const { problems } = place({ ...compare, headings: ["Garden ".repeat(20), "West"] });
    expect(problems).toEqual([expect.stringMatching(/the headings does not fit; shorten them/)]);
  });

  it("counts the parts of a table, and only sections that are there", () => {
    const { slides } = place(
      { layout: "section", title: "Costs" },
      table("Item", "Soil", 3),
      table("Item", "Pots", 3),
      { layout: "section", title: "Dates" },
      table("Item", "Soil", 3),
    );
    const words = slides.map(({ shapes }) =>
      textShapes(shapes).map(({ paragraphs }) => paragraphs[0]!.text),
    );
    expect(words).toEqual([
      ["Costs", "01"],
      ["Cost", "1 / 2"],
      ["Cost", "2 / 2"],
      ["Dates", "02"],
      ["Cost"],
    ]);
  });

  it("aligns a column of amounts at its end, and one with words at its start", () => {
    const rows = [
      ["Item", "Price", "Change", "Note"],
      ["Soil", "$1.2m", "+18%", "40 bags"],
      ["Pots", "(120)", "", "12"],
    ];
    const { slides } = place({ layout: "table", title: "Cost", rows });
    const [shape] = tableShapes(slides[0]!.shapes);
    for (const { cells } of shape!.rows)
      expect(cells.map(({ side }) => side)).toEqual(["start", "end", "end", "start"]);
  });

  it("uses the italic only for text it has every letter of", () => {
    const serif = (title: string) =>
      textShapes(
        placeDeck({ style: "Warm", slides: [{ layout: "title", title }] }).slides[0]!.shapes,
      )[0]!.serif;
    expect(["Trip to Japan", "Café “Ö”", "Reise 東京", "Сад"].map(serif)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("shows a whole picture, at the slide's edge where its box is", () => {
    const portrait = { width: 100, height: 200 };
    const box = { x: 0, y: 0, w: 504, h: 540 };
    expect(pictureInBox(box, portrait)).toEqual({ x: 0, y: 0, w: 270, h: 540 });
    expect(pictureInBox({ ...box, x: 456 }, portrait)).toMatchObject({ x: 690, w: 270 });
    expect(pictureInBox({ ...box, w: 960 }, portrait)).toMatchObject({ x: 345, w: 270 });
  });

  it("keeps an Arabic line whole that Arial keeps whole", () => {
    // It is 543 wide in Arial at 36 points.
    const line = "فتح ثلاثة متاجر جديدة في المدينة قبل نهاية العام";
    expect(wrapText(line, 600, 36, false).lines).toEqual([line]);
  });

  it("leaves room for a wider font in a large Arabic title", () => {
    const size = (title: string) =>
      textShapes(place({ layout: "title", title }).slides[0]!.shapes)[0]!;
    const { size: points, w } = size("ميزانية الربع الأول");
    // Its width in DejaVu Sans, which stands in where Arial is missing.
    expect(textWidth("ميزانية الربع الأول", points, false) / 0.74).toBeLessThanOrEqual(w);
  });

  it("counts a Korean syllable once", () => {
    const title = "2027년 상반기 신제품 출시 전략 및 마케팅 계획";
    expect(place({ layout: "title", title }).problems).toEqual([]);
  });

  it("says where a web address too long for its box can go", () => {
    const address = `https://example.test/${"garden".repeat(20)}`;
    expect(place(bullets(address), table("Item", address, 3)).problems).toEqual([
      expect.stringMatching(/the bullet list .* put the address in the notes/),
      expect.stringMatching(/the table .* put the address in the notes/),
    ]);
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
    expect([color("Item"), color("Soil"), color("Pots")]).toEqual(["19181C", "FFFCF4", "FFFCF4"]);
  });

  it("keeps the speaker's notes, in the slide's notes page too", async () => {
    const noted: Deck = { ...deck, slides: [{ ...deck.slides[0]!, notes: "Say <hello> first" }] };
    const bytes = await writeDeckFile("Plan", noted, placeDeck(noted).slides, {});
    expect(readDeckFile(bytes)?.deck).toEqual(noted);
    const page = strFromU8(unzipSync(bytes)["ppt/notesSlides/notesSlide1.xml"]!);
    expect(page).toContain("Say &lt;hello&gt; first");
    expect(sampleSvg(placeDeck(noted).slides, "Bold")).not.toContain("first");
  });

  it("writes every slide of a long deck, each with its own notes", async () => {
    const long: Deck = {
      style: "Clean",
      slides: Array.from({ length: 24 }, (_, index) => ({
        layout: "bullets",
        title: `Step ${index + 1}`,
        bullets: Array.from({ length: 5 }, (_, at) => `Point ${index + 1}.${at + 1} of the plan`),
        notes: `Note ${index + 1}: ${"say this slowly ".repeat(37)}end ${index + 1}.`,
      })),
    };
    const { slides, problems } = placeDeck(long);
    expect(problems).toEqual([]);
    const parts = unzipSync(await writeDeckFile("Plan", long, slides, {}));
    const pages = (kind: string) =>
      Object.keys(parts).filter((name) => name.startsWith(`ppt/${kind}`) && name.endsWith(".xml"));
    expect([pages("slides/"), pages("notesSlides/")].map(({ length }) => length)).toEqual([24, 24]);
    for (const [index, slide] of long.slides.entries()) {
      const xml = (kind: string) => strFromU8(parts[`ppt/${kind}${index + 1}.xml`]!);
      if (slide.layout !== "bullets") continue;
      for (const bullet of slide.bullets) expect(xml("slides/slide")).toContain(`>${bullet}<`);
      expect(xml("notesSlides/notesSlide")).toContain(slide.notes);
    }
  });

  it("breaks a large title where the sample does", async () => {
    const title = "Quarterly sales review for the whole team";
    const own: Deck = { style: "Clean", slides: [{ layout: "section", title }] };
    const { slides } = placeDeck(own);
    const { lines } = textShapes(slides[0]!.shapes)[0]!.paragraphs[0]!;
    expect(lines.length).toBeGreaterThan(1);
    const xml = strFromU8(
      unzipSync(await writeDeckFile("Plan", own, slides, {}))["ppt/slides/slide1.xml"]!,
    );
    const drawn = sampleSvg(slides, "Clean");
    for (const line of lines) {
      expect(xml).toContain(`<a:t>${line}</a:t>`);
      expect(drawn).toContain(`>${line}</text>`);
    }
    expect(xml.match(/<a:br/g)).toHaveLength(lines.length - 1);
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
  const { svg, missing } = deckSampleSvg(slides, "Clean");
  expect(missing).toEqual(["👩🏽‍💻", "❤️", ..."屋上庭園", ..."ग्राहक", "🎈"]);
  expect(svg).toContain(">Garden &amp; план<");
  expect(svg).not.toContain("屋");
  // Marks take no width: four letters at 44 points.
  expect(svg).toMatch(/width="176" [^>]*opacity="0.5"/);
  expect(svg.match(/opacity/g)).toHaveLength(4);
  expect(sampleSvg(slides, "Clean", (char) => char !== "屋")).toContain(">ग्राहक<");
  // Mobile crops pictures of other proportions.
  expect(svg).toContain('width="960" height="1440"');
});

it("leaves number emoji and pictures out of a sample, and draws signs a font has", () => {
  const texts = ["1️⃣ Soil 🗓", "Beds ⏱", "Paths ✔ ©"];
  const { slides } = place({ layout: "bullets", title: "Plan", bullets: texts });
  const { svg, missing } = deckSampleSvg(slides, "Clean", (char) => char !== "🗓" && char !== "⏱");
  expect(missing).toEqual(["1️⃣", "🗓", "⏱"]);
  for (const line of ["Soil", "Beds", "Paths ✔ ©"]) expect(svg).toContain(`>${line}<`);
  expect(deckSampleSvg(slides, "Clean").missing).toEqual(["1️⃣", "🗓"]);
});

it("draws a given picture in a sample, and a box for one not given yet", () => {
  const { slides } = place({ layout: "picture", title: "Site", picture: "map" });
  const picture = { mimeType: "image/png" as const, bytes: Uint8Array.of(1), width: 4, height: 3 };
  const given = sampleSvg(slides, "Clean", undefined, { map: picture });
  expect(given).toContain('width="608" height="456" href="data:image/png;base64,AQ=="');
  expect(sampleSvg(slides, "Clean")).not.toContain("<image");
});

it("writes and draws a slide mostly in Hebrew or Arabic from the right", async () => {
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
  // All but the price, whose sign or currency would change sides.
  const [first, second] = textShapes(slides[0]!.shapes).slice(1);
  expect(first!.x).toBeGreaterThan(second!.x);
  const svg = sampleSvg(slides, "Clean");
  expect(svg.match(/direction="rtl"/g)).toHaveLength(7);
  expect(svg).toMatch(/<text (?:(?!direction)[^>])*>600</);
  expect(svg.indexOf("מחיר")).toBeLessThan(svg.indexOf("פריט"));
  const file = unzipSync(await writeDeckFile("Plan", deck, slides, {}));
  const [text, table] = [1, 2].map((n) => strFromU8(file[`ppt/slides/slide${n}.xml`]!));
  expect(text!.match(/<a:pPr rtl="1" {2}algn="r"/g)).toHaveLength(3);
  expect(table!.indexOf("מחיר")).toBeLessThan(table!.indexOf("פריט"));

  const oneWord = "The word שלום means peace";
  const hebrew = { ...bullets("Costs fell"), title: "תוכנית" };
  const number: Deck["slides"][number] = { layout: "section", title: "2027" };
  const directions = (...deck: Deck["slides"]) => place(...deck).slides.map(({ rtl }) => rtl);
  expect(directions(number, hebrew, number, { ...bullets("Hi"), title: oneWord })).toEqual([
    false,
    true,
    true,
    false,
  ]);
  // A sample knows only the first slides, and runs as they do in the whole deck.
  expect(directions(number, hebrew)).toEqual([false, true]);
});

describe("colors", () => {
  const colors = DeckColorsSchema.parse({
    background: "#0f2a1d",
    text: "F3F7F2",
    accent: "7bd389",
  });
  const slides: Deck["slides"] = [{ layout: "title", title: "Garden" }, table("Item", "Soil", 3)];

  it("take the place of a style's own in the sample, the file and its data", async () => {
    for (const style of DECK_STYLES) {
      const deck: Deck = { style, colors, slides };
      const placed = placeDeck(deck);
      expect(placed.problems).toEqual([]);
      const own = sampleSvg(placeDeck({ style, slides }).slides, style);
      const svg = sampleSvg(placed.slides, style);
      const bytes = await writeDeckFile("Garden", deck, placed.slides, {});
      const parts = unzipSync(bytes);
      const file = [1, 2].map((n) => strFromU8(parts[`ppt/slides/slide${n}.xml`]!)).join("");
      for (const color of Object.values(colors)) {
        expect(svg).toContain(`#${color}`);
        expect(own).not.toContain(`#${color}`);
        expect(file).toContain(`"${color}"`);
      }
      expect(readDeckFile(bytes)?.deck).toEqual(deck);
    }
  });

  it("refuses text too close to the background, and no accent", () => {
    const problems = (change: object) =>
      placeDeck({ style: "Bold", colors: { ...colors, ...change }, slides }).problems;
    expect(problems({ text: "3A6A4F" })).toEqual([expect.stringContaining("too close")]);
    expect(problems({ background: "FFFFFF", text: "767676", accent: "000000" })).toHaveLength(1);
    expect(problems({ accent: "777777" })).toEqual([]);
  });
});
