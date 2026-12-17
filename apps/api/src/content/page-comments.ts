import type { CodexLiveCatalog } from "@rakazo/adapters";
import type { Actor, PageEditEvent, PageEditInput } from "@rakazo/contracts";
import { resolveAnchor } from "@rakazo/page-kit/anchors";
import type { RouterDeps } from "../router.js";
import { askPageChat, ownPageChat, PageAskNotAllowedError } from "./page-ask.js";
import type { PageCommentRequest } from "./page-comments.prompt.js";
import { pageCommentsRequest } from "./page-comments.prompt.js";

/**
 * An owner's queued comments, sent to the page's bot as one request. Each comment's block is found
 * again in the page's current source first: the bot is shown the source and told which comments
 * lost their block, and nothing is sent when the page moved past the version the owner was
 * looking at or when every block is gone.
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
  if (page.currentVersion !== input.expectedVersion) {
    yield { kind: "stale", version: page.currentVersion };
    return;
  }
  const current = await deps.prisma.pageVersion.findUnique({
    where: { pageId_version: { pageId: page.id, version: page.currentVersion } },
    select: { source: true },
  });
  const lost: string[] = [];
  const found: PageCommentRequest[] = [];
  for (const comment of input.comments) {
    const element = current && resolveAnchor(current.source, comment.anchor);
    if (!element) {
      lost.push(comment.id);
      continue;
    }
    found.push({
      component: element.name,
      label: comment.label,
      quote: comment.anchor.quote,
      note: comment.note,
      start: element.start,
      end: element.end,
      excerpt: current.source.slice(element.start, element.end),
    });
  }
  if (lost.length) yield { kind: "lost", ids: lost };
  if (!found.length) return;

  const turn = askPageChat(
    deps,
    actor,
    page,
    chat,
    { text: pageCommentsRequest(page.currentVersion, found), clientNonce: input.clientNonce },
    signal,
    stillAuthorized,
  );
  for await (const event of turn) {
    if (event.kind === "working") {
      yield event;
      continue;
    }
    // The turn is over: a new version means the bot changed the page, whatever it said after.
    const after = await deps.prisma.page.findUnique({
      where: { id: page.id },
      select: { currentVersion: true },
    });
    const text = event.kind === "answer" ? event.text : "";
    if (after && after.currentVersion > page.currentVersion)
      yield { kind: "edited", version: after.currentVersion, text };
    else yield event.kind === "answer" ? { kind: "unchanged", text } : event;
  }
}
