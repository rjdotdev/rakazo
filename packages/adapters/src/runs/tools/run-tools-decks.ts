import { isDeepStrictEqual } from "node:util";
import {
  ATTACHMENT_MAX_BYTES,
  attachmentSizeLabel,
  SLIDE_SAMPLE_MIME_TYPE,
} from "@rakazo/contracts";
import type { Deck, DeckColors } from "@rakazo/contracts/deck";
import { DECK_STYLES } from "@rakazo/contracts/deck";
import { containsSecret, isBackgroundRunTrigger, redactSecrets } from "@rakazo/core";
import type { PlacedSlide } from "@rakazo/core/deck/deck";
import { placeDeck } from "@rakazo/core/deck/deck";
import type { DeckPicture } from "@rakazo/core/deck/deck-file";
import { readDeckFile, writeDeckFile } from "@rakazo/core/deck/deck-file";
import { deckSampleSvg } from "@rakazo/core/deck/deck-sample";
import { conversationRunsWhere } from "@rakazo/db";
import { z } from "zod";
import { VERSION_ENDING } from "../../storage/thread-artifacts.js";
import { MAKE_DECK_TOOL, MakeDeckInput } from "../../tools/builtin-decks.tool-definition.js";
import { deckPdf } from "../../tools/deck-pdf.js";
import { installedGlyphs, plotSvgToPng } from "../../tools/plot-tool.js";
import type { RunContext } from "../assembly/run-context.js";
import type { ToolCall, ToolHandlers } from "./run-tool-gate.js";
import { artifactGroupId, postFile, settledByOtherAttempt } from "./run-tools-files.js";
import {
  parsePageImageSources,
  preparePageImages,
  reachableFiles,
} from "./run-tools-page-images.js";

/** Slides a sample shows of each style. */
const SAMPLE_SLIDES = 2;
/** Pixels of a picture's longer side in a sample: enough to look sharp, small enough for an SVG. */
const SAMPLE_PICTURE_EDGE = 1_000;
const REFUSED = "Nothing was sent. Fix these and call make_deck again.";
const NO_PDF = "No PDF could be made of this deck.";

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
  if (!input.success)
    return call.finish({ error: REFUSED, problems: [z.prettifyError(input.error)] });
  const { artifactId, images = {}, pdf, ...changes } = input.data;
  if (!ctx.deps.artifacts) return call.finish({ error: "File storage is unavailable." });

  const previous = artifactId ? await savedDeck(ctx, artifactId) : undefined;
  if (previous && "error" in previous) return call.finish(previous);
  if (previous && !Object.keys({ ...changes, ...images }).length) {
    if (pdf) return postPdf(ctx, call, previous);
    return call.finish({ artifactId, name: previous.name, ...previous.deck });
  }
  const slides = changes.slides ?? previous?.deck.slides;
  if (!slides) return call.finish({ error: "A new deck needs slides." });
  const given = (changes.title ?? previous?.name)?.replace(/\.pptx$/i, "");
  // The first file keeps its own ending, and each version counts on from it.
  const name = previous ? given?.replace(VERSION_ENDING, "") : given;
  if (!name) return call.finish({ error: "A new deck needs a title." });
  if (containsSecret([slides, name], ctx.secrets))
    return call.finish({ error: "The deck contains a secret value; remove it and try again." });

  const style = changes.style ?? previous?.deck.style;
  // A look chosen again without colors has its own back.
  const colors = changes.colors ?? (changes.style ? undefined : previous?.deck.colors);
  if (!style) return postSamples(ctx, call, slides, images, colors);

  const deck: Deck = { style, ...(colors && { colors }), slides };
  const placed = placeDeck(deck);
  const kept = previous?.pictures ?? {};
  const missing = pictureNames(slides).filter(
    (name) => !Object.hasOwn(images, name) && !Object.hasOwn(kept, name),
  );
  const problems = [
    ...placed.problems,
    ...missing.map((name) => `Picture ${name} is not in images.`),
  ];
  if (problems.length) return call.finish({ error: REFUSED, problems });
  const pictures = await deckPictures(ctx, call, slides, images, kept);
  if (pictures.problems.length) return call.finish({ error: REFUSED, problems: pictures.problems });
  const bytes = await writeDeckFile(name, deck, placed.slides, pictures.ready);
  if (!isDeepStrictEqual(readDeckFile(bytes)?.deck, deck))
    return call.finish({ error: "The file did not come out right, so nothing was sent." });
  if (bytes.byteLength > maxBytes(ctx))
    return call.finish({
      error: REFUSED,
      problems: [
        `The file is over ${attachmentSizeLabel(maxBytes(ctx))}: use fewer or smaller pictures.`,
      ],
    });
  const stem = name.replace(/[\\/:*?"<>|\s]+/g, " ").replace(/^ |[ .]+$/g, "") || "Slides";
  const wantsPdf = pdf ?? !previous;
  const pages = wantsPdf ? await sendablePdf(ctx, placed.slides, pictures.ready) : undefined;
  const file = {
    path: `${stem}${previous?.ending ?? ""}.pptx`,
    bytes,
    versionOf: previous?.versionOf ?? null,
    companions: pages && [{ extension: ".pdf", bytes: pages }],
  };
  return postFile(ctx, call, file, (saved, _earlier, [companion]) => ({
    ok: true,
    artifactId: saved.id,
    name: saved.name,
    slides: slides.length,
    ...(wantsPdf && { pdf: companion?.name ?? NO_PDF }),
  }));
}

/** The PDF of a saved deck by itself: no new version of the deck. */
async function postPdf(
  ctx: RunContext,
  call: ToolCall,
  { deck, pictures: kept, name }: Exclude<Awaited<ReturnType<typeof savedDeck>>, { error: string }>,
) {
  const pictures = await deckPictures(ctx, call, deck.slides, {}, kept);
  const bytes = await sendablePdf(ctx, placeDeck(deck).slides, pictures.ready);
  if (!bytes) return call.finish({ error: NO_PDF });
  const file = { path: name.replace(/\.pptx$/i, ".pdf"), bytes };
  return postFile(ctx, call, file, (saved) => ({ ok: true, pdf: saved.name }));
}

async function sendablePdf(ctx: RunContext, ...deck: [PlacedSlide[], Record<string, DeckPicture>]) {
  const bytes = await deckPdf(...deck, ctx.context.signal);
  return bytes && bytes.byteLength <= maxBytes(ctx) ? bytes : undefined;
}

const maxBytes = (ctx: RunContext) => ctx.deps.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES;

/** A deck this person can reach, or one made in this same chat, whoever asked for it. */
async function savedDeck(ctx: RunContext, artifactId: string) {
  const { run } = ctx;
  const { prisma } = ctx.deps;
  const row = await prisma.artifact.findFirst({
    where: { id: artifactId, spaceId: run.spaceId },
    select: {
      id: true,
      name: true,
      storageKey: true,
      size: true,
      groupId: true,
      memberUserId: true,
      runId: true,
      rootArtifact: { select: { id: true, name: true } },
    },
  });
  const chat = conversationRunsWhere(ctx.source.conversationThreadId ?? run.threadId);
  const madeHere =
    row?.runId && (await prisma.run.count({ where: { id: row.runId, ...chat } })) > 0;
  if (
    !row ||
    !(madeHere || (await prisma.artifact.count({ where: await reachableFiles(ctx, [artifactId]) })))
  )
    return { error: "No chat file with that artifactId." };
  const saved =
    row.size <= maxBytes(ctx)
      ? readDeckFile(await ctx.deps.artifacts!.get(row.storageKey, ctx.context))
      : undefined;
  if (!saved)
    return {
      error:
        "This file was not made with make_deck or was edited since; make a new deck from its current content.",
    };
  const root = row.rootArtifact ?? row;
  const savedHere =
    row.groupId === ((await artifactGroupId(ctx)) ?? null) &&
    row.memberUserId === ctx.privateMemberUserId;
  const [ending = ""] = VERSION_ENDING.exec(root.name.replace(/\.pptx$/i, "")) ?? [];
  return { ...saved, name: row.name, ending, versionOf: savedHere ? root.id : null };
}

async function postSamples(
  ctx: RunContext,
  call: ToolCall,
  slides: Deck["slides"],
  images: Record<string, string>,
  colors: DeckColors | undefined,
) {
  if (isBackgroundRunTrigger(ctx.run.trigger))
    return call.finish({ error: "Nobody can choose a style here; pass one." });
  const shown = slides.slice(0, SAMPLE_SLIDES);
  const looks = DECK_STYLES.map((style) => ({
    style,
    ...placeDeck({ style, colors, slides: shown }),
  }));
  const { problems } = looks[0]!;
  if (problems.length) return call.finish({ error: REFUSED, problems });
  const pictures = await deckPictures(ctx, call, shown, images, {});
  const { default: sharp } = await import("sharp");
  for (const picture of Object.values(pictures.ready))
    picture.bytes = await sharp(picture.bytes)
      .resize(SAMPLE_PICTURE_EDGE, SAMPLE_PICTURE_EDGE, { fit: "inside", withoutEnlargement: true })
      .toBuffer();
  const hasGlyph = await installedGlyphs();
  const samples: { filePath: string; bytes: Uint8Array; mimeType: string }[] = [];
  for (const { style, slides } of looks) {
    const svg = deckSampleSvg(slides, style, hasGlyph, pictures.ready);
    const bytes = await plotSvgToPng(svg);
    samples.push({
      filePath: `Slide sample ${style}.png`,
      bytes,
      mimeType: SLIDE_SAMPLE_MIME_TYPE,
    });
  }
  const { filePath: path, ...last } = samples.pop()!;
  return postFile(
    ctx,
    call,
    { path, ...last },
    (saved, earlier) => ({
      ok: true,
      samples: [...earlier, saved].map(({ id }, index) => ({
        style: DECK_STYLES[index],
        artifactId: id,
      })),
      ...(pictures.problems.length ? { problems: pictures.problems } : {}),
    }),
    samples,
  );
}

const pictureNames = (slides: Deck["slides"]) =>
  slides.flatMap((slide) => (slide.layout === "picture" ? [slide.picture] : []));

/**
 * The pictures the slides name, as far as they are newly given or already in the deck, and why
 * the others could not be had.
 */
async function deckPictures(
  ctx: RunContext,
  call: ToolCall,
  slides: Deck["slides"],
  images: Record<string, string>,
  kept: Record<string, Pick<DeckPicture, "mimeType" | "bytes">>,
): Promise<{ ready: Record<string, DeckPicture>; problems: string[] }> {
  const names = new Set(pictureNames(slides));
  const sources = parsePageImageSources(
    Object.fromEntries(Object.entries(images).filter(([name]) => names.has(name))),
  );
  if (typeof sources === "string") return { ready: {}, problems: [sources] };
  const { default: sharp } = await import("sharp");
  const ready: [string, DeckPicture][] = [];
  const problems: string[] = [];
  for (const name of names) {
    if (!Object.hasOwn(sources, name)) {
      if (!Object.hasOwn(kept, name)) continue;
      const { width, height } = await sharp(kept[name]!.bytes).metadata();
      ready.push([name, { ...kept[name]!, width, height }]);
      continue;
    }
    const prepared = await preparePageImages(ctx, call, { [name]: sources[name]! });
    if ("problems" in prepared) {
      problems.push(...prepared.problems);
      continue;
    }
    const given = prepared.images[name]!;
    // Older PowerPoint versions cannot show WebP.
    const image = sharp(given.bytes);
    const mimeType = (await image.metadata()).hasAlpha ? "image/png" : "image/jpeg";
    const bytes = await (mimeType === "image/png"
      ? image.png()
      : image.jpeg({ quality: 85 })
    ).toBuffer();
    ready.push([name, { mimeType, bytes, width: given.width, height: given.height }]);
  }
  if (problems.length)
    problems.push(
      "If a picture cannot be had, give its slide bullets instead or leave the slide out.",
    );
  return { ready: Object.fromEntries(ready), problems };
}
