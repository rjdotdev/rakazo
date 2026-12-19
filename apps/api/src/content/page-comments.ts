import type { CodexLiveCatalog } from "@rakazo/adapters";
import type { Actor, PageEditEvent, PageEditInput, PageEditScope } from "@rakazo/contracts";
import { PageEditScopeSchema } from "@rakazo/contracts";
import { pageElements, resolveAnchor } from "@rakazo/page-kit/anchors";
import type { RouterDeps } from "../router.js";
import { askPageChat, ownPageChat, PageAskNotAllowedError, pageAskNonce } from "./page-ask.js";
import type { PageCommentNote } from "./page-comments.prompt.js";
import { pageCommentsRequest } from "./page-comments.prompt.js";

/**
 * An owner's queued comments, sent to the page's bot as one request. Each comment's block is found
 * again in the page's current source first: the comments whose block is gone are reported and
 * dropped, and nothing is sent when the page moved past the version the owner was looking at or
 * when every block is gone. The turn runs with the blocks as its scope, which `save_page` enforces,
 * and the comments count as changed only when that run saved the page.
 */
export async function* sendPageComments(
  deps: RouterDeps & { codexCatalog?: CodexLiveCatalog },
  actor: Actor,
  input: PageEditInput,
  signal?: AbortSignal,
  stillAuthorized?: () => Promise<boolean>,
): AsyncGenerator<PageEditEvent> {
  const { page, chat } = await ownPageChat(deps, actor, input.pageId);
  if (!chat) throw new PageAskNotAllowedError();
  // A send repeated under the same nonce, after its response was lost, reports what its turn did.
  const done = await savedByTurn(deps, actor, input.clientNonce);
  if (done) {
    yield { kind: "edited", version: done };
    return;
  }
  if (page.currentVersion !== input.expectedVersion) {
    yield { kind: "stale", version: page.currentVersion };
    return;
  }
  const current = await deps.prisma.pageVersion.findUnique({
    where: { pageId_version: { pageId: page.id, version: page.currentVersion } },
    select: { source: true },
  });
  const elements = current ? pageElements(current.source) : [];
  const lost: string[] = [];
  const spots: PageEditScope["spots"] = [];
  const notes: PageCommentNote[] = [];
  for (const comment of input.comments) {
    const element = resolveAnchor(elements, comment.anchor);
    if (!element) {
      lost.push(comment.id);
      continue;
    }
    const n = spots.length + 1;
    spots.push({ n, start: element.start, end: element.end });
    notes.push({ n, note: comment.note, quote: comment.anchor.quote, label: comment.label });
  }
  if (lost.length) yield { kind: "lost", ids: lost };
  if (!spots.length) return;

  const pageEdit: PageEditScope = { pageId: page.id, version: page.currentVersion, spots };
  const turn = askPageChat(
    deps,
    actor,
    page,
    chat,
    { text: pageCommentsRequest(notes), clientNonce: input.clientNonce },
    signal,
    stillAuthorized,
    pageEdit,
  );
  for await (const event of turn) {
    if (event.kind === "working") {
      yield event;
      continue;
    }
    // The turn is over. Only a save made by this turn's own run counts, whatever else changed
    // the page meanwhile and whatever the bot said.
    const saved = await savedByTurn(deps, actor, input.clientNonce);
    if (saved) yield { kind: "edited", version: saved };
    else if (event.kind === "answer") yield { kind: "unchanged" };
    else yield event;
  }
}

/** The version the comments' own run committed, if it did. */
async function savedByTurn(deps: RouterDeps, actor: Actor, clientNonce: string) {
  const runs = await deps.prisma.run.findMany({
    where: {
      spaceId: actor.spaceId,
      userId: actor.userId,
      sourceMessage: { clientNonce: pageAskNonce(clientNonce) },
    },
    select: { pageEdit: true },
  });
  for (const { pageEdit } of runs) {
    const scope = PageEditScopeSchema.safeParse(pageEdit);
    if (scope.success && scope.data.saved) return scope.data.saved;
  }
  return undefined;
}
