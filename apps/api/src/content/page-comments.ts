import type { CodexLiveCatalog } from "@rakazo/adapters";
import { readPublicTask } from "@rakazo/adapters";
import type { Actor, PageEditEvent, PageEditInput, PageEditScope } from "@rakazo/contracts";
import { PageEditScopeSchema } from "@rakazo/contracts";
import { pageElements, resolveAnchor } from "@rakazo/page-kit/anchors";
import type { RouterDeps } from "../router.js";
import {
  askPageChat,
  ownPageChat,
  PageAskNotAllowedError,
  pageAskNonce,
  pageAskOutcome,
} from "./page-ask.js";
import { pageCommentsRequest } from "./page-comments.prompt.js";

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
  const previous = await commentTurn(deps, actor, input);
  if (previous?.saved) {
    yield { kind: "edited", version: previous.saved };
    return;
  }
  if (page.currentVersion !== input.expectedVersion) {
    if (!previous) {
      yield { kind: "stale", version: page.currentVersion };
      return;
    }
    const task = await readPublicTask(deps.prisma, {
      taskId: previous.taskId,
      userId: actor.userId,
      spaceId: actor.spaceId,
    });
    const result = pageAskOutcome(task);
    yield result.kind === "answer" ? { kind: "unchanged" } : result;
    return;
  }
  const current = await deps.prisma.pageVersion.findUnique({
    where: { pageId_version: { pageId: page.id, version: page.currentVersion } },
    select: { source: true },
  });
  const elements = current ? pageElements(current.source) : [];
  const lost: string[] = [];
  const spots: PageEditScope["spots"] = [];
  const notes: PageEditInput["comments"] = [];
  for (const comment of input.comments) {
    const element = resolveAnchor(elements, comment.anchor);
    if (!element) {
      lost.push(comment.id);
      continue;
    }
    const n = spots.length + 1;
    spots.push({ n, start: element.start, end: element.end });
    notes.push(comment);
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
    const saved = (await commentTurn(deps, actor, input))?.saved;
    if (saved) yield { kind: "edited", version: saved };
    else if (event.kind === "answer") yield { kind: "unchanged" };
    else yield event;
  }
}

async function commentTurn(deps: RouterDeps, actor: Actor, input: PageEditInput) {
  const runs = await deps.prisma.run.findMany({
    where: {
      spaceId: actor.spaceId,
      userId: actor.userId,
      sourceMessage: { clientNonce: pageAskNonce(input.clientNonce) },
    },
    select: { pageEdit: true, taskId: true },
  });
  let replyTaskId: string | undefined;
  for (const { pageEdit, taskId } of runs) {
    const scope = PageEditScopeSchema.safeParse(pageEdit);
    if (!scope.success || scope.data.pageId !== input.pageId) continue;
    if (scope.data.saved) return { taskId, saved: scope.data.saved };
    replyTaskId ??= taskId;
  }
  return replyTaskId ? { taskId: replyTaskId, saved: undefined } : undefined;
}
