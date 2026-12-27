import type { MessageBlock, PageEditInput, PageMark, PageSpot } from "@rakazo/contracts";
import { PAGE_COMMENTS_MAX, PageSpotSchema } from "@rakazo/contracts";
import type { PageCitation } from "./page-citations.js";
import { citationKey, isPageComment, pagePickKey } from "./page-citations.js";
import { changedPageMarks, followPageSpot } from "./page-spots.js";

export type PageRect = { x: number; y: number; width: number; height: number };

/** What the owner pointed at: a block, a part inside it by its child numbers, or words in it. */
export type PagePick = { spot: PageSpot; path?: number[]; words?: true };

/** A place the page outlines and reports, without what was written there. */
export type PageCommentItem = Pick<PageSpot, "start" | "end" | "hash" | "repeat" | "copy"> & {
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
  const known = marks.find(
    (mark) => mark.start === picked.start && mark.end === picked.end && mark.hash === picked.hash,
  );
  if (!known) return null;
  // The page says which entry it drew; it counts when the source has that one entry.
  const { copy: said, ...spotted } = picked;
  const copy = known.copies?.filter((each) => each === said).length === 1 ? said : undefined;
  return {
    pick: {
      spot: { ...spotted, ...(copy ? { copy } : {}) },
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

/** The parts to outline: those with a waiting comment and the one being written about. */
export function waitingPagePicks(
  comments: readonly WaitingPageComment[],
  note: { pick: PagePick; lost?: true } | null,
): PagePick[] {
  const shown = [...comments, ...(note ? [note] : [])].filter(({ lost }) => !lost);
  return [...new Map(shown.map(({ pick }) => [pagePickKey(pick), pick])).values()];
}

export function pageCommentsMessage(on: boolean, picks: readonly PagePick[]) {
  return {
    type: "rakazo-page:comments" as const,
    on,
    items: picks.map((pick): PageCommentItem => {
      const { start, end, hash, repeat, copy, text } = pick.spot;
      return {
        id: pagePickKey(pick),
        start,
        end,
        hash,
        ...(repeat === undefined ? {} : { repeat }),
        ...(copy ? { copy } : {}),
        ...(pick.path ? { path: pick.path } : {}),
        ...(pick.words ? { words: text } : {}),
      };
    }),
  };
}

/**
 * Lets a new version of a page take over from the one on screen: scrolled to the same place, with
 * an outline on the commented blocks and whatever else changed.
 */
export function pageResumeMessage(
  top: number | null,
  before: readonly PageMark[],
  after: readonly PageMark[],
  commented: readonly PageSpot[],
) {
  const spots = commented.flatMap((spot) => followPageSpot(before, spot) ?? []);
  const changed = changedPageMarks(before, after, spots);
  return {
    type: "rakazo-page:resume" as const,
    ...(top === null ? {} : { top }),
    changed: changed.map(({ start, end, hash, repeat, copy }) => ({
      start,
      end,
      hash,
      ...(repeat === undefined ? {} : { repeat }),
      ...(copy ? { copy } : {}),
    })),
  };
}

/**
 * The waiting comments against the page as it is now: each follows its block when that only moved,
 * and one whose block is gone or changed is `lost` until it is picked again. The same list when
 * nothing is different.
 */
export function followPageComments(
  citations: readonly PageCitation[],
  page: { id: string; marks: readonly PageMark[] },
): readonly PageCitation[] {
  let changed = false;
  const next = citations.map((citation) => {
    if (!isPageComment(citation) || citation.page.id !== page.id) return citation;
    const found = followPageSpot(page.marks, citation.pick.spot);
    const lost: true | undefined = found ? undefined : true;
    const pick = found ? { ...citation.pick, spot: found } : citation.pick;
    const isSame =
      pagePickKey(pick) === pagePickKey(citation.pick) &&
      pick.spot.repeat === citation.pick.spot.repeat;
    if (citation.lost === lost && isSame) return citation;
    changed = true;
    return { ...citation, lost, pick };
  });
  return changed ? next : citations;
}

/** The comment a filled-in box makes, named by what the owner saw at the place. */
export function pageComment(
  page: { id: string; title: string },
  pick: PagePick,
  comment: string,
): WaitingPageComment {
  return {
    page: { id: page.id, title: page.title },
    anchor: { section: page.title },
    text: pick.spot.text || page.title,
    comment: comment.trim(),
    pick,
  };
}

/**
 * Adds a comment to the waiting ones, in place of the one it edits. One message carries the
 * comments of one page, and only so many; past that nothing changes and the reason comes back.
 */
export function withPageComment(
  citations: readonly PageCitation[],
  comment: WaitingPageComment,
  edited?: PageCitation,
): { citations: PageCitation[] } | { full: true } | { otherPage: string } {
  const key = citationKey(comment);
  const at = citations.findIndex((item) => item === edited || citationKey(item) === key);
  const others = citations.filter(
    (item, index) => index !== at && item !== edited && citationKey(item) !== key,
  );
  const comments = others.filter(isPageComment);
  const elsewhere = comments.find((item) => item.page.id !== comment.page.id);
  if (elsewhere) return { otherPage: elsewhere.page.title };
  if (comments.length >= PAGE_COMMENTS_MAX) return { full: true };
  const place = at < 0 ? others.length : at;
  return { citations: [...others.slice(0, place), comment, ...others.slice(place)] };
}

type ProgressMessage = {
  role: string;
  runId?: string;
  createdAt?: string;
  blocks: readonly MessageBlock[];
};
type ProgressRun = { id: string; botId: string; createdAt?: string };

/**
 * What became of the newest comments on this page: they wait for the bot to finish something else,
 * it is working on them, it replied, or it ended without a word. Null when there are none, and once
 * the conversation moved on.
 */
export type PageEditProgress<T, R> =
  | { state: "queued" | "working"; run: R }
  | { state: "replied"; reply: T }
  | { state: "silent" };

export function pageEditProgress<T extends ProgressMessage, R extends ProgressRun>(
  messages: readonly T[],
  activeRuns: readonly R[],
  pageId: string,
): PageEditProgress<T, R> | null {
  const asks = (message: T) =>
    message.role === "user" &&
    message.blocks.some((block) => block.kind === "page_edit" && block.pageId === pageId);
  const at = messages.map(asks).lastIndexOf(true);
  const asked = messages[at];
  if (!asked) return null;
  const later = messages.slice(at + 1);
  if (asked.runId) {
    const run = activeRuns.find(({ id }) => id === asked.runId);
    if (run) return { state: "working", run };
  } else {
    // Comments sent to a busy bot do not name the turn they get once it is free.
    const others = new Set(later.map((message) => message.role === "user" && message.runId));
    const run = activeRuns.find(({ id }) => !others.has(id));
    const before = (a = "", b = "") => Date.parse(a) < Date.parse(b);
    if (run) return { state: before(run.createdAt, asked.createdAt) ? "queued" : "working", run };
  }
  // An answer to the bot's own question belongs to a turn that has already spoken.
  const spoke = new Set<string | undefined>([asked.runId]);
  for (const { role, runId } of later) {
    if (role === "bot") spoke.add(runId);
    else if (role === "user" && !(runId && spoke.has(runId))) return null;
  }
  const reply = later.findLast(
    (message) =>
      message.role === "bot" &&
      (!asked.runId || message.runId === asked.runId) &&
      message.blocks.some((block) => block.kind === "text" && block.text.trim()),
  );
  return reply ? { state: "replied", reply } : { state: "silent" };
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
