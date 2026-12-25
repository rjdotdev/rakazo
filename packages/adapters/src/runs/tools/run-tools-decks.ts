import { ATTACHMENT_MAX_BYTES } from "@rakazo/contracts";
import type { Deck } from "@rakazo/contracts/deck";
import { DECK_STYLES } from "@rakazo/contracts/deck";
import { containsSecret, isBackgroundRunTrigger, redactSecrets } from "@rakazo/core";
import { placeDeck } from "@rakazo/core/deck/deck";
import type { DeckPicture } from "@rakazo/core/deck/deck-file";
import { readDeckFile, writeDeckFile } from "@rakazo/core/deck/deck-file";
import { deckSampleSvg } from "@rakazo/core/deck/deck-sample";
import { z } from "zod";
import { MAKE_DECK_TOOL, MakeDeckInput } from "../../tools/builtin-decks.tool-definition.js";
import { plotSvgToPng } from "../../tools/plot-tool.js";
import type { RunContext } from "../assembly/run-context.js";
import { markReadOutsideContent } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";
import type { AttachmentBlock } from "./run-tools-files.js";
import {
  artifactGroupId,
  postFile,
  saveWorkspaceFile,
  settledByOtherAttempt,
} from "./run-tools-files.js";
import {
  parsePageImageSources,
  preparePageImages,
  reachableFiles,
} from "./run-tools-page-images.js";

/** Slides a sample shows of each style. */
const SAMPLE_SLIDES = 2;

export const deckTools: ToolHandlers = {
  async [MAKE_DECK_TOOL](ctx, call) {
    try {
      return await makeDeck(ctx, call);
    } catch (error) {
      ctx.context.signal.throwIfAborted();
      const settled = await settledByOtherAttempt(ctx, call, error);
      if (settled !== undefined) return settled;
      const message = error instanceof Error ? error.message : "could not make the deck";
      return call.finish({ error: redactSecrets(message, ctx.secrets) });
    }
  },
};

async function makeDeck(ctx: RunContext, call: ToolCall) {
  const input = MakeDeckInput.safeParse(call.args);
  if (!input.success) return call.finish({ error: z.prettifyError(input.error) });
  const { artifactId, title, images = {} } = input.data;
  if (!ctx.deps.artifacts) return call.finish({ error: "File storage is unavailable." });

  const previous = artifactId ? await savedDeck(ctx, artifactId) : undefined;
  if (previous && "error" in previous) return call.finish(previous);
  if (previous && !input.data.slides && !input.data.style && !Object.keys(images).length) {
    // The file can hold text from outside this chat, like a page's stored source.
    await markReadOutsideContent(ctx, previous.deck);
    return call.finish({ artifactId, title: previous.title, ...previous.deck });
  }
  const slides = input.data.slides ?? previous?.deck.slides;
  if (!slides) return call.finish({ error: "A new deck needs slides." });
  const name = (previous?.title ?? title)?.replace(/\.pptx$/i, "");
  if (!name) return call.finish({ error: "A new deck needs a title." });
  if (containsSecret([slides, name], ctx.secrets))
    return call.finish({ error: "The deck contains a secret value; remove it and try again." });

  const style = input.data.style ?? previous?.deck.style;
  if (!style) return postSamples(ctx, call, slides);

  const deck: Deck = { style, slides };
  const placed = placeDeck(deck);
  if (placed.problems.length)
    return call.finish({ error: "Nothing was sent.", problems: placed.problems });
  const pictures = await deckPictures(ctx, call, deck, images, previous?.pictures ?? {});
  if ("problems" in pictures)
    return call.finish({ error: "Nothing was sent.", problems: pictures.problems });
  const file = {
    path: `${name.replace(/[\\/:*?"<>|]/g, " ")}.pptx`,
    bytes: await writeDeckFile(name, deck, placed.slides, pictures.ready),
  };
  return postFile(ctx, call, file, (id) => ({ ok: true, artifactId: id, slides: slides.length }));
}

async function savedDeck(ctx: RunContext, artifactId: string) {
  const row = await ctx.deps.prisma.artifact.findFirst({
    where: reachableFiles(ctx, [artifactId]),
    select: { name: true, storageKey: true, size: true },
  });
  if (!row) return { error: "No chat file with that artifactId." };
  const saved =
    row.size <= (ctx.deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES)
      ? readDeckFile(await ctx.deps.artifacts!.get(row.storageKey, ctx.context))
      : undefined;
  if (!saved)
    return {
      error:
        "This file was not made with make_deck or was edited since; make a new deck from its current content.",
    };
  return { ...saved, title: row.name };
}

async function postSamples(ctx: RunContext, call: ToolCall, slides: Deck["slides"]) {
  if (isBackgroundRunTrigger(ctx.run.trigger))
    return call.finish({ error: "Nobody can choose a style here; pass one." });
  const samples: { path: string; bytes: Uint8Array }[] = [];
  for (const style of DECK_STYLES) {
    const placed = placeDeck({ style, slides: slides.slice(0, SAMPLE_SLIDES) });
    if (placed.problems.length)
      return call.finish({ error: "Nothing was sent.", problems: placed.problems });
    const bytes = await plotSvgToPng(deckSampleSvg(placed.slides, style));
    samples.push({ path: `Slide sample ${style}.png`, bytes });
  }
  const last = samples.pop()!;
  const blocks: AttachmentBlock[] = [];
  const owner = { botId: ctx.bot.id, groupId: await artifactGroupId(ctx) };
  for (const { path, bytes } of samples)
    blocks.push((await saveWorkspaceFile(ctx, call, path, bytes, owner)).block);
  return postFile(ctx, call, last, () => ({ ok: true, samples: DECK_STYLES }), blocks);
}

/** Every picture the slides name: newly given ones, or the ones the deck already holds. */
async function deckPictures(
  ctx: RunContext,
  call: ToolCall,
  deck: Deck,
  images: Record<string, string>,
  kept: Record<string, Pick<DeckPicture, "mimeType" | "bytes">>,
): Promise<{ ready: Record<string, DeckPicture> } | { problems: string[] }> {
  const names = deck.slides.flatMap((slide) => (slide.layout === "picture" ? [slide.picture] : []));
  const sources = parsePageImageSources(
    Object.fromEntries(Object.entries(images).filter(([name]) => names.includes(name))),
  );
  if (typeof sources === "string") return { problems: [sources] };
  const missing = names.filter(
    (name) => !Object.hasOwn(sources, name) && !Object.hasOwn(kept, name),
  );
  if (missing.length)
    return { problems: missing.map((name) => `Picture ${name} is not in images.`) };
  const prepared = await preparePageImages(ctx, call, sources);
  if ("problems" in prepared) return prepared;
  const { default: sharp } = await import("sharp");
  const ready: Record<string, DeckPicture> = {};
  for (const name of new Set(names)) {
    const given = prepared.images[name];
    if (!given) {
      const { width, height } = await sharp(kept[name]!.bytes).metadata();
      ready[name] = { ...kept[name]!, width, height };
      continue;
    }
    // Older PowerPoint versions cannot show WebP.
    const image = sharp(given.bytes);
    const mimeType = (await image.metadata()).hasAlpha ? "image/png" : "image/jpeg";
    const bytes = await (mimeType === "image/png"
      ? image.png()
      : image.jpeg({ quality: 85 })
    ).toBuffer();
    ready[name] = { mimeType, bytes, width: given.width, height: given.height };
  }
  return { ready };
}
