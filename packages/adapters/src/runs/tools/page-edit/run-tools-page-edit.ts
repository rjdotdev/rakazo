import type { PageEditBlock } from "@rakazo/contracts";
import { pageImageNames, storedMessageBlocks, turnPageEdit } from "@rakazo/db";
import {
  checkPageEdit,
  followPageSpots,
  outsidePageSpots,
  pageSpotValues,
} from "@rakazo/page-kit/page-edit";
import { argumentGiven } from "../../../bots/update-bot-patch.js";
import type { RunContext } from "../../assembly/run-context.js";
import {
  PAGE_EDIT_GONE,
  PAGE_EDIT_METADATA,
  PAGE_EDIT_UNREADABLE,
  pageEditOtherPage,
  pageEditOutside,
  pageEditSharedImage,
} from "./run-tools-page-edit.prompt.js";

/** How much of a commented part's code a page read repeats. */
const SPOT_CODE_MAX_LENGTH = 3_000;
/** Saves since the comments that are followed one by one; past it only the first and last count. */
const FOLLOWED_VERSIONS_MAX = 20;

type PageNow = { id: string; title: string; currentVersion: number };

/** The comments this turn answers, which limit what it may change. */
export const loadPageEdit = ({ deps, run }: RunContext) => turnPageEdit(deps.prisma, run.id);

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
export async function versionsSince(
  ctx: RunContext,
  edit: PageEditBlock,
  page: Omit<PageNow, "title">,
) {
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

/** Whether only this turn has saved the page since the comments: each save posts its card. */
async function savedAlone({ deps, run }: RunContext, edit: PageEditBlock, page: PageNow) {
  const saves = page.currentVersion - edit.version;
  if (!saves) return true;
  const cards = await deps.prisma.message.findMany({
    where: { runId: run.id, role: "bot" },
    select: { id: true, blocks: true },
  });
  const own = cards
    .flatMap(storedMessageBlocks)
    .flatMap((block) => (block.kind === "page" && block.pageId === page.id ? [block.version] : []));
  return new Set(own).size === saves;
}

/** Why the new source or pictures reach past the commented parts; undefined when they do not. */
export async function pageEditProblem(
  ctx: RunContext,
  edit: PageEditBlock,
  page: PageNow,
  save: { source: string; images: readonly string[] },
): Promise<string | undefined> {
  const all = await versionsSince(ctx, edit, page);
  // What this turn did may be done again in another way, so its saves count as one.
  const versions = (await savedAlone(ctx, edit, page)) ? all.slice(0, 1) : all;
  const current = versions.at(-1);
  const spots = current === undefined ? [] : await followPageSpots(versions, edit.spots);
  if (current === undefined || !spots.length) return PAGE_EDIT_GONE;
  const check = await checkPageEdit(current, save.source, spots);
  if (!check.ok) return pageEditOutside(check);
  if (!save.images.length) return undefined;
  const shown = pageImageNames(await outsidePageSpots(current, spots));
  const shared = save.images.find((name) => shown.has(name));
  return shared && pageEditSharedImage(shared);
}

const shortened = (code: string) =>
  code.length > SPOT_CODE_MAX_LENGTH ? `${code.slice(0, SPOT_CODE_MAX_LENGTH)}…` : code;

/**
 * The commented parts as a page read shows them, by the number of their comment, with what else
 * belongs to them. A part that is gone keeps its number, so no other is taken for it.
 */
export async function commentedSpots(ctx: RunContext, edit: PageEditBlock, page: PageNow) {
  const versions = await versionsSince(ctx, edit, page);
  const current = versions.at(-1) ?? "";
  const numbered = edit.spots.map((spot, index) => ({ ...spot, comment: index + 1 }));
  const now = versions.length ? await followPageSpots(versions, numbered) : [];
  const { own, entries } = await pageSpotValues(current, now);
  return {
    commentedSpots: numbered.map(({ comment, text }) => {
      const spot = now.find((item) => item.comment === comment);
      if (!spot) return { comment, text, gone: true };
      const entry = entries.get(spot);
      return {
        comment,
        text,
        // Drawn several times from this code: only the copy that was picked is meant.
        ...(spot.repeat === undefined ? {} : { copy: spot.repeat + 1 }),
        ...(entry === undefined ? {} : { listEntry: shortened(entry) }),
        code: shortened(current.slice(spot.start, spot.end)),
      };
    }),
    ...(own.length ? { commentedValues: own } : {}),
  };
}
