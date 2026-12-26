import * as z from "zod";

const DECK_MAX_SLIDES = 30;
/** One-line bullets and table rows that fit a slide in the smallest comfortable size. */
const DECK_MAX_BULLETS = 12;
export const DECK_MAX_ROWS = 11;
const DECK_MAX_COLUMNS = 8;
export const DECK_STYLES = ["Clean", "Bold", "Warm"] as const;
export type DeckStyle = (typeof DECK_STYLES)[number];

/** One line of clean text: PowerPoint files cannot hold control characters. */
export const line = (max: number, what = "text") =>
  z
    .string()
    .max(max, { error: `At most ${max} characters fit this ${what}; shorten it.` })
    .overwrite((text) => text.replace(/[\p{Cc}\p{Cs}\s\uFFFE\uFFFF]+/gu, " ").trim());
const title = line(200, "title").min(1);
const text = line(300);
const bullets = z
  .array(line(500, "bullet").min(1))
  .min(1)
  .max(DECK_MAX_BULLETS, {
    error: `At most ${DECK_MAX_BULLETS} bullets fit; use right (a second column) or another slide.`,
  });
const slide = {
  title,
  notes: line(2_000, "note").optional().describe("What the speaker says; not shown on the slide."),
};

const DeckSlideSchema = z.discriminatedUnion("layout", [
  z.strictObject({ layout: z.literal("title"), ...slide, text: text.optional() }),
  z.strictObject({ layout: z.literal("section"), ...slide, text: text.optional() }),
  z
    .strictObject({
      layout: z.literal("bullets"),
      ...slide,
      bullets,
      right: bullets.optional().describe("A second column."),
      ordered: z
        .literal(true)
        .optional()
        .describe("Number these actions in order. Use one column."),
      headings: z
        .array(title)
        .length(2)
        .optional()
        .describe("Labels for the two columns, in reading order. Requires right."),
    })
    .refine(({ ordered, right }) => !ordered || !right, {
      error: "Numbered actions use one column: leave out right and headings, or ordered.",
    })
    .refine(({ headings, right }) => !headings || right, {
      error: "headings name two columns: add right, or leave headings out.",
    }),
  z.strictObject({
    layout: z.literal("picture"),
    ...slide,
    picture: z.string().describe("A name from images."),
    bullets: bullets.optional().describe("Shown beside the picture."),
  }),
  z.strictObject({
    layout: z.literal("table"),
    ...slide,
    rows: z
      .array(
        z
          .array(line(200, "cell"))
          .min(2)
          .max(DECK_MAX_COLUMNS, {
            error: `At most ${DECK_MAX_COLUMNS} columns fit; use fewer, or another table.`,
          }),
      )
      .min(2)
      .max(DECK_MAX_ROWS, {
        error: `At most ${DECK_MAX_ROWS} rows fit, header included; continue on another slide.`,
      })
      .refine((rows) => rows.every((row) => row.length === rows[0]?.length), {
        error: "Every row needs the same number of cells.",
      })
      .describe("The first row is the header."),
  }),
]);
export const DeckSlidesSchema = z.array(DeckSlideSchema).min(1).max(DECK_MAX_SLIDES);

const color = z
  .string()
  .regex(/^#?[\da-fA-F]{6}$/, { error: "Give a color as six hex digits, like 1F5FD0." })
  .overwrite((hex) => hex.replace("#", "").toUpperCase());
export const DeckColorsSchema = z.strictObject({ background: color, text: color, accent: color });
export type DeckColors = z.infer<typeof DeckColorsSchema>;

export const DeckSchema = z.object({
  style: z.enum(DECK_STYLES),
  colors: DeckColorsSchema.optional(),
  slides: DeckSlidesSchema,
});
export type Deck = z.infer<typeof DeckSchema>;
