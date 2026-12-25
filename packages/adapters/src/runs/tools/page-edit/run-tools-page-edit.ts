import type { PageEditBlock, PageSpot } from "@rakazo/contracts";
import { PageEditBlock as PageEditBlockSchema } from "@rakazo/contracts";
import { pageImageNames, readMessageBlocks } from "@rakazo/db";
import { checkPageEdit, followPageSpots, outsidePageSpots } from "@rakazo/page-kit/page-edit";
import { argumentGiven } from "../../../bots/update-bot-patch.js";
import type { RunContext } from "../../assembly/run-context.js";
import { isDelegatedRun, loadRunOrigin } from "../../lifecycle/run-origin.js";
import {
  PAGE_EDIT_GONE,
  PAGE_EDIT_METADATA,
  PAGE_EDIT_OUTSIDE,
  PAGE_EDIT_UNREADABLE,
  pageEditOtherPage,
  pageEditShared,
  pageEditSharedImage,
} from "./run-tools-page-edit.prompt.js";

/** How much of a commented part's code a page read repeats. */
const SPOT_CODE_MAX_LENGTH = 3_000;
/** Saves since the comments that are followed one by one; past it only the first and last count. */
const FOLLOWED_VERSIONS_MAX = 20;

type PageNow = { id: string; title: string; currentVersion: number };

/**
 * The comments this turn answers, which limit what it may save: they are on the message that
 * started it, also for a helper it started. "unreadable" when that message lost entries.
 */
export async function loadPageEdit(ctx: RunContext): Promise<PageEditBlock | "unreadable" | null> {
  const { deps, run } = ctx;
  const origin = isDelegatedRun(run.trigger) ? await loadRunOrigin(deps.prisma, run) : run;
  if (!origin?.sourceMessageId) return null;
  const message = await deps.prisma.message.findUnique({
    where: { id: origin.sourceMessageId },
    select: { id: true, blocks: true },
  });
  if (!message) return null;
  const { blocks, intact } = readMessageBlocks(message);
  const block = blocks.find((item) => item.kind === "page_edit");
  if (!block) return intact ? null : "unreadable";
  return PageEditBlockSchema.safeParse(block).data ?? "unreadable";
}

/** Why a turn that answers comments may not make this save, whatever it does to the source. */
export function pageEditRefusal(
  edit: PageEditBlock | "unreadable",
  page: PageNow | null,
  args: Record<string, unknown>,
): string | undefined {
  if (edit === "unreadable") return PAGE_EDIT_UNREADABLE;
  if (page?.id !== edit.pageId) return pageEditOtherPage(edit.pageId);
  const retitled = argumentGiven(args.title) && String(args.title).trim() !== page.title;
  return retitled ||
    argumentGiven(args.icon) ||
    argumentGiven(args.iconColor) ||
    typeof args.pin === "boolean"
    ? PAGE_EDIT_METADATA
    : undefined;
}

/** The versions from the commented one to the current one, oldest first; none when it is gone. */
async function versionsSince(ctx: RunContext, edit: PageEditBlock, page: PageNow) {
  const { version } = edit;
  const many = page.currentVersion - version > FOLLOWED_VERSIONS_MAX;
  const rows = await ctx.deps.prisma.pageVersion.findMany({
    where: {
      pageId: page.id,
      version: many
        ? { in: [version, page.currentVersion] }
        : { gte: version, lte: page.currentVersion },
    },
    orderBy: { version: "asc" },
    select: { version: true, source: true },
  });
  return rows[0]?.version === version ? rows.map((row) => row.source) : [];
}

/** Why the new source or pictures reach past the commented parts; undefined when they do not. */
export async function pageEditProblem(
  ctx: RunContext,
  edit: PageEditBlock,
  page: PageNow,
  save: { source: string; images: readonly string[] },
): Promise<string | undefined> {
  const versions = await versionsSince(ctx, edit, page);
  const current = versions.at(-1);
  const spots = current === undefined ? [] : followPageSpots(versions, edit.spots);
  if (current === undefined || !spots.length) return PAGE_EDIT_GONE;
  const check = checkPageEdit(current, save.source, spots);
  if (!check.ok) return check.shared.length ? pageEditShared(check.shared) : PAGE_EDIT_OUTSIDE;
  if (!save.images.length) return undefined;
  const shown = pageImageNames(outsidePageSpots(current, spots));
  const shared = save.images.find((name) => shown.has(name));
  return shared && pageEditSharedImage(shared);
}

function spotCode(source: string, { start, end }: Pick<PageSpot, "start" | "end">): string {
  const code = source.slice(start, end);
  return code.length > SPOT_CODE_MAX_LENGTH ? `${code.slice(0, SPOT_CODE_MAX_LENGTH)}…` : code;
}

/** The commented parts as a page read shows them, in the order of the comments. */
export async function commentedSpots(ctx: RunContext, edit: PageEditBlock, page: PageNow) {
  const versions = await versionsSince(ctx, edit, page);
  const current = versions.at(-1);
  if (current === undefined) return [];
  // Once the page changed, comments whose parts lie together may share one.
  if (versions.length > 1)
    return followPageSpots(versions, edit.spots).map((spot) => ({ code: spotCode(current, spot) }));
  return edit.spots.map((spot, index) => ({
    comment: index + 1,
    text: spot.text,
    // Drawn several times from this code: only the copy that was picked is meant.
    ...(spot.repeat === undefined ? {} : { copy: spot.repeat + 1 }),
    code: spotCode(current, spot),
  }));
}
