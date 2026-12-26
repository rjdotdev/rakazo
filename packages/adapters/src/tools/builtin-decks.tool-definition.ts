import type { ConnectorTool } from "@rakazo/adapter-kit";
import { DECK_STYLES, DeckColorsSchema, DeckSlidesSchema, line } from "@rakazo/contracts/deck";
import { z } from "zod";

export const MAKE_DECK_TOOL = "make_deck";

export const MakeDeckInput = z.object({
  title: line(120).min(1).optional().describe("Names the file of a new deck, or renames one."),
  slides: DeckSlidesSchema.optional().describe("Every slide of the deck, in order."),
  style: z.enum(DECK_STYLES).optional(),
  colors: DeckColorsSchema.optional().describe(
    "Three hex colors used in place of the style's own.",
  ),
  images: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      "Pictures the slides name, each an http(s) address, a chat file's artifactId or a path on your computer. For a chart, use render_plot's file.",
    ),
  pdf: z
    .boolean()
    .optional()
    .describe("Also send a PDF of a changed deck. true with only artifactId sends just the PDF."),
  artifactId: z
    .string()
    .optional()
    .describe("The deck file to read or change, from this tool's result or read_history."),
  newest: z
    .string()
    .optional()
    .describe(
      "The newest version's artifactId, given only to go back to the older one in artifactId.",
    ),
});

export const deckTool: ConnectorTool = {
  name: MAKE_DECK_TOOL,
  description:
    "Make a presentation and send it to the chat as a PowerPoint file; a new deck also comes as a PDF. For a new deck, first call it with title, only the first two slides with their images, and no style: this posts a sample picture of each style. Only then ask with ask_user which of the returned styles to use, offering no others, with the outline of the whole deck, one line per slide, as detail. Then call it with that style and every slide. Skip the samples only if the user named a style or said they do not want to choose; being told to go on is neither. For another look, or one taken from a file, picture or page, pass colors and show samples again. To change a deck, call it with only its artifactId to read the slides, then with the artifactId and every slide, changed ones included; this sends the next version, keeping its style, colors and pictures unless you pass others. Text that does not fit is refused with the slide it is on: shorten it or continue on another slide, and call again. Keep bullets short, and put one idea on a slide. Give a key figure or statement as a single bullet under its label. For a full picture use its caption as the title and omit bullets. Use a later title slide for a closing action or an exact quote, with the source in text. Put sources for figures in notes. Never invent figures or quotes.",
  inputSchema: z.toJSONSchema(MakeDeckInput, { io: "input" }),
};
