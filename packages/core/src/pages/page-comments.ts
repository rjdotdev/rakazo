import type { PageEditInput, PageSpot } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX, PageSpotSchema } from "@rakazo/contracts";
import type { PageMark } from "./page-spots.js";
import { findPageSpot, pagePickKey } from "./page-spots.js";
import type { PageCitation } from "./review.js";

export type PageRect = { x: number; y: number; width: number; height: number };

/** What the owner pointed at: a block, a part inside it by its child numbers, or words in it. */
export type PagePick = { spot: PageSpot; path?: number[]; words?: true };

/** A place the page outlines and reports, without what was written there. */
export type PageCommentItem = Pick<PageSpot, "start" | "end" | "hash" | "repeat"> & {
  id: string;
  path?: number[];
  words?: string;
};

/** A waiting comment: a citation that knows its place in the page's source. */
export type WaitingPageComment = PageCitation & { pick: PagePick };

const PATH_MAX = 40;
const ID_MAX_LENGTH = 1_000;
/** The waiting comments and the open box. */
const PLACES_MAX = PAGE_COMMENTS_MAX + 1;

export const isPageComment = (citation: PageCitation): citation is WaitingPageComment =>
  citation.pick !== undefined;

function pageRect(value: unknown): PageRect | null {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  const fits = [x, y, width, height].every(
    (side) => typeof side === "number" && Number.isFinite(side) && Math.abs(side) <= 1_000_000,
  );
  return fits && (width as number) >= 0 && (height as number) >= 0
    ? ({ x, y, width, height } as PageRect)
    : null;
}

/** A place the page says was clicked; null unless it is one of the shown page's own blocks. */
export function pageCommentPick(
  message: unknown,
  marks: readonly PageMark[],
): { pick: PagePick; rect: PageRect } | null {
  if (!message || typeof message !== "object") return null;
  const { type, spot, path, words, rect } = message as Record<string, unknown>;
  if (type !== "rakazo-page:comment-pick") return null;
  const picked = PageSpotSchema.safeParse(spot).data;
  const box = pageRect(rect);
  const inner =
    path === undefined ||
    (Array.isArray(path) &&
      path.length <= PATH_MAX &&
      path.every((index) => Number.isInteger(index) && index >= 0));
  if (!picked || !box || !inner || (words !== undefined && words !== true)) return null;
  if (words && !picked.text.trim()) return null;
  const known = marks.some(
    (mark) =>
      mark.start === picked.start && mark.end === picked.end && mark.hash === picked.hash,
  );
  if (!known) return null;
  return {
    pick: {
      spot: picked,
      ...(path ? { path: path as number[] } : {}),
      ...(words ? { words } : {}),
    },
    rect: box,
  };
}

/** Where the commented places stand in the frame now; null for one that is not showing. */
export function pageCommentPlaces(message: unknown): Map<string, PageRect | null> | null {
  if (!message || typeof message !== "object") return null;
  const { type, places } = message as { type?: unknown; places?: unknown };
  if (type !== "rakazo-page:comment-places" || !Array.isArray(places)) return null;
  const found = new Map<string, PageRect | null>();
  for (const place of places.slice(0, PLACES_MAX)) {
    if (typeof place?.id === "string" && place.id.length <= ID_MAX_LENGTH)
      found.set(place.id, pageRect(place.rect));
  }
  return found;
}

export function pageScrollTop(message: unknown): number | null {
  if (!message || typeof message !== "object") return null;
  const { type, top } = message as { type?: unknown; top?: unknown };
  return type === "rakazo-page:scroll" && Number.isSafeInteger(top) && (top as number) >= 0
    ? (top as number)
    : null;
}

export function pageCommentsMessage(on: boolean, picks: readonly PagePick[]) {
  return {
    type: "rakazo-page:comments" as const,
    on,
    items: picks.map((pick): PageCommentItem => {
      const { start, end, hash, repeat, text } = pick.spot;
      return {
        id: pagePickKey(pick),
        start,
        end,
        hash,
        ...(repeat === undefined ? {} : { repeat }),
        ...(pick.path ? { path: pick.path } : {}),
        ...(pick.words ? { words: text } : {}),
      };
    }),
  };
}

/**
 * The waiting comments against the page as it is now: each follows its block when that only moved,
 * and one whose block is gone or changed is `lost` until it is picked again. The same list when
 * nothing is different.
 */
export function followPageComments(
  citations: PageCitation[],
  page: { id: string; marks: readonly PageMark[] },
): PageCitation[] {
  let changed = false;
  const next = citations.map((citation) => {
    if (!isPageComment(citation) || citation.page.id !== page.id) return citation;
    const { spot } = citation.pick;
    const found = findPageSpot(page.marks, spot);
    const lost: true | undefined = found ? undefined : true;
    if (
      citation.lost === lost &&
      (!found || (found.start === spot.start && found.end === spot.end))
    )
      return citation;
    changed = true;
    const at = found ? { ...spot, start: found.start, end: found.end } : spot;
    return { ...citation, lost, pick: { ...citation.pick, spot: at } };
  });
  return changed ? next : citations;
}

/** The places a message's comments are about, for the server to limit its turn to. */
export function pageEditInput(citations: readonly PageCitation[]): PageEditInput | undefined {
  const comments = citations.filter(isPageComment);
  const first = comments[0];
  return (
    first && {
      pageId: first.page.id,
      spots: comments.map((comment) => comment.pick.spot),
    }
  );
}
