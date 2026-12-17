import type { CodexLiveCatalog } from "@rakazo/adapters";
import type { Actor, PageEditEvent, PageEditInput } from "@rakazo/contracts";
import { resolveAnchor } from "@rakazo/page-kit/anchors";
import type { RouterDeps } from "../router.js";
import {
  askPageChat,
  ownPageChat,
  PAGE_ASK_STILL_WORKING,
  PageAskNotAllowedError,
} from "./page-ask.js";
import type { PageCommentRequest } from "./page-comments.prompt.js";
import { pageCommentOutcomes, pageCommentsRequest } from "./page-comments.prompt.js";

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
  const found: { id: string; request: PageCommentRequest }[] = [];
  for (const comment of input.comments) {
    const again = comment.again;
    if (!comment.anchor) {
      // A note about the whole page has no block to find.
      found.push({
        id: comment.id,
        request: {
          component: null,
          label: "",
          note: comment.note,
          start: 0,
          end: 0,
          excerpt: "",
          again,
        },
      });
      continue;
    }
    const element =
      current &&
      resolveAnchor(current.source, comment.anchor, comment.anchor.quote ?? comment.label);
    if (!element) {
      lost.push(comment.id);
      continue;
    }
    found.push({
      id: comment.id,
      request: {
        component: element.name,
        label: comment.label,
        quote: comment.anchor.quote,
        note: comment.note,
        start: element.start,
        end: element.end,
        excerpt: current.source.slice(element.start, element.end),
        again,
      },
    });
  }
  if (lost.length) yield { kind: "lost", ids: lost };
  if (!found.length) return;
  const ids = found.map(({ id }) => id);
  const text = pageCommentsRequest(
    page.currentVersion,
    found.map(({ request }) => request),
  );

  const target = chat;
  // One more try when the turn itself failed and left the page alone; a bot still working is not retried.
  async function* ask(second: boolean): AsyncGenerator<PageEditEvent> {
    const turn = askPageChat(
      deps,
      actor,
      page,
      target,
      { text, clientNonce: second ? `${input.clientNonce}:retry` : input.clientNonce },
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
      const changed = after && after.currentVersion > page.currentVersion;
      if (
        event.kind === "failed" &&
        !changed &&
        !second &&
        event.message !== PAGE_ASK_STILL_WORKING
      ) {
        yield* ask(true);
        return;
      }
      const reported = pageCommentOutcomes(event.kind === "answer" ? event.text : "", ids);
      if (changed) yield { kind: "edited", version: after.currentVersion, ...reported };
      else if (event.kind === "answer") yield { kind: "unchanged", ...reported };
      else yield event;
    }
  }
  yield* ask(false);
}
