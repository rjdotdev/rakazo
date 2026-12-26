import type { Actor, PageEditBlock, PageEditInput } from "@rakazo/contracts";
import { AI_CONSENT_REQUIRED } from "@rakazo/contracts";
import { ClientError, followPageSpot } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { ChatMovedError, IsolationError, turnPageEdit } from "@rakazo/db";
import { pageSourceMarks } from "@rakazo/page-kit/page-marks";
import { aiConsentStatus } from "../account/ai-consent.js";
import type { RouterDeps } from "../router.js";
import type { RequestedSend, UserSendInput } from "../threads/thread-send.js";

export class PageSpotsChangedError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "The page changed and a commented part is no longer there. Pick it again.",
      "PAGE_SPOTS_CHANGED",
    );
  }
}

/**
 * A send with comments on a page, before it is saved: its AI data sharing is settled, and in a group the bot that made the page answers.
 */
export async function withPageEdit(
  deps: RouterDeps,
  actor: Actor,
  { fromPage, ...input }: RequestedSend,
): Promise<UserSendInput> {
  if (typeof fromPage !== "object") return { ...input, fromPage };
  const chat = input.groupId ? { groupId: input.groupId } : { botId: input.botId };
  const page = await ownedPage(deps.prisma, actor, fromPage.pageId, chat);
  const consent = await aiConsentStatus(deps, actor, { ...chat, uses: ["model", "memory"] });
  // A service the bot runs without may stay declined, as for any other message.
  if (consent.recipients.some((item) => !item.allowed && !(item.optional && item.declined)))
    throw new ClientError("FORBIDDEN", AI_CONSENT_REQUIRED, "AI_CONSENT_REQUIRED");
  return {
    ...input,
    fromPage: true,
    pageEdit: fromPage,
    ...(page.groupId && page.botId
      ? { mentions: [...(input.mentions ?? []), { kind: "bot", id: page.botId }] }
      : {}),
  };
}

type PageReader = Pick<Prisma.TransactionClient, "page">;

/** The person's own page, in the chat it belongs to. */
async function ownedPage(
  prisma: PageReader,
  actor: Actor,
  pageId: string,
  chat: { botId?: string; groupId?: string },
) {
  const page = await prisma.page.findFirst({
    where: {
      id: pageId,
      spaceId: actor.spaceId,
      userId: actor.userId,
      ...(chat.groupId ? { groupId: chat.groupId } : { botId: chat.botId, groupId: null }),
    },
    select: { id: true, botId: true, groupId: true, memberUserId: true, currentVersion: true },
  });
  if (!page) throw new IsolationError();
  return page;
}

/**
 * The comments that limit the turn a message starts: its own, or those of the turn whose question
 * it answers, which it may do with a picture that starts a turn instead of resuming that one.
 */
export async function messagePageEdit(
  tx: Prisma.TransactionClient,
  actor: Actor,
  target: { threadId: string; botId?: string; groupId?: string },
  edit: PageEditInput | undefined,
  asking: readonly { id: string }[],
): Promise<PageEditBlock[]> {
  if (edit) return [await resolvePageEdit(tx, actor, target, edit)];
  for (const { id } of asking) {
    const answered = await turnPageEdit(tx, id);
    if (answered === "unreadable") throw new PageSpotsChangedError();
    if (answered) return [answered];
  }
  return [];
}

/**
 * The commented places as they are in the page now. When one of them is gone or has changed,
 * nothing is sent.
 */
async function resolvePageEdit(
  tx: Prisma.TransactionClient,
  actor: Actor,
  target: { threadId: string; botId?: string; groupId?: string },
  edit: PageEditInput,
): Promise<PageEditBlock> {
  const page = await ownedPage(tx, actor, edit.pageId, target);
  // A page made in a private chat is changed only from there.
  if (page.memberUserId) {
    const thread = await tx.thread.findUnique({
      where: { id: target.threadId },
      select: { memberUserId: true },
    });
    if (thread?.memberUserId !== page.memberUserId) throw new ChatMovedError();
  }
  const version = await tx.pageVersion.findUnique({
    where: { pageId_version: { pageId: page.id, version: page.currentVersion } },
    select: { source: true },
  });
  const marks = await pageSourceMarks(version?.source ?? "");
  const spots = edit.spots.map((spot) => {
    const found = followPageSpot(marks, spot);
    if (!found) throw new PageSpotsChangedError();
    return found;
  });
  return { kind: "page_edit", pageId: page.id, version: page.currentVersion, spots };
}
