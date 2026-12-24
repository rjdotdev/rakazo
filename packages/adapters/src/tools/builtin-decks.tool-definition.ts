import type { ConnectorTool } from "@rakazo/adapter-kit";
import { DECK_STYLES, DeckSlidesSchema } from "@rakazo/contracts/deck";
import { z } from "zod";

export const MAKE_DECK_TOOL = "make_deck";

export const MakeDeckInput = z.object({
  title: z.string().trim().min(1).max(120).optional().describe("Names the file of a new deck."),
  slides: DeckSlidesSchema.optional().describe("Every slide of the deck, in order."),
  style: z.enum(DECK_STYLES).optional(),
  images: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      "Pictures the slides name, each an http(s) address, a chat file's artifactId or a path on your computer. For a chart, use render_plot's file.",
    ),
  artifactId: z
    .string()
    .optional()
    .describe("The deck file to read or change, from this tool's result or read_history."),
});

export const deckTool: ConnectorTool = {
  name: MAKE_DECK_TOOL,
  description:
    "Make a presentation and send it to the chat as a PowerPoint file. For a new deck, first call it with title and only the first two slides and no style: this posts a sample picture of each style. Ask which one with ask_user, then call it with that style and every slide. Skip the samples if the user named a style or wants it without choosing. To change a deck, call it with only its artifactId to read the slides, then with the artifactId and every slide, changed ones included; this sends the next version, keeping its style and pictures unless you pass others. Text that does not fit is refused with the slide to shorten. Keep bullets short, and put one idea on a slide.",
  inputSchema: z.toJSONSchema(MakeDeckInput, { io: "input" }),
};
