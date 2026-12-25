import * as z from "zod";

const DECK_MAX_SLIDES = 30;
export const DECK_STYLES = ["Clean", "Bold", "Warm"] as const;
export type DeckStyle = (typeof DECK_STYLES)[number];

/** One line of clean text: PowerPoint files cannot hold control characters. */
export const line = (max: number) =>
  z
    .string()
    .max(max)
    .overwrite((text) => text.replace(/[\p{Cc}\p{Cs}\s\uFFFE\uFFFF]+/gu, " ").trim());
// These limits only stop abuse: whether a text fits its slide is checked when it is placed.
const title = line(1_000).min(1);
const text = line(2_000);
const bullets = z.array(text.min(1)).min(1).max(100);

const DeckSlideSchema = z.discriminatedUnion("layout", [
  z.strictObject({ layout: z.literal("title"), title, text: text.optional() }),
  z.strictObject({ layout: z.literal("section"), title, text: text.optional() }),
  z.strictObject({
    layout: z.literal("bullets"),
    title,
    bullets,
    right: bullets.optional().describe("A second column."),
  }),
  z.strictObject({
    layout: z.literal("picture"),
    title,
    picture: z.string().describe("A name from images."),
    bullets: bullets.optional().describe("Shown beside the picture."),
  }),
  z.strictObject({
    layout: z.literal("table"),
    title,
    rows: z
      .array(z.array(text).min(2).max(20))
      .min(2)
      .max(100)
      .refine((rows) => rows.every((row) => row.length === rows[0]?.length), {
        error: "Every row needs the same number of cells.",
      })
      .describe("The first row is the header."),
  }),
]);
export const DeckSlidesSchema = z.array(DeckSlideSchema).min(1).max(DECK_MAX_SLIDES);
export const DeckSchema = z.object({ style: z.enum(DECK_STYLES), slides: DeckSlidesSchema });
export type Deck = z.infer<typeof DeckSchema>;
