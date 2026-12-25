import type { Actor, PageEditBlock, PageEditInput } from "@rakazo/contracts";
import { AI_CONSENT_REQUIRED } from "@rakazo/contracts";
import { ClientError, findPageSpot, pageMarks } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { ChatMovedError, IsolationError } from "@rakazo/db";
import { pageViewerCode } from "@rakazo/page-kit/compile";
import { pageSourceMarks } from "@rakazo/page-kit/page-edit";
import { markPageSource } from "@rakazo/page-kit/page-source";
import { aiConsentStatus } from "../account/ai-consent.js";
import type { RouterDeps } from "../router.js";
import type { UserSendInput } from "../threads/thread-send.js";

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
 * The stored code with every element's place in the source on it, so its owner can comment on any
 * block. Undefined when it cannot be made; the page then opens without comments.
 */
export function markedPageCode(source: string): string | undefined {
  const marked = markPageSource(source);
  const code = marked === null ? undefined : pageViewerCode(marked);
  return code && pageMarks(code).length ? code : undefined;
}

/**
 * A send with comments on a page, before it is saved: its AI data sharing is allowed, as for the
 * page's own questions, and in a group the bot that made the page answers.
 */
export async function withPageEdit(
  deps: RouterDeps,
  actor: Actor,
  input: UserSendInput,
): Promise<UserSendInput> {
  if (!input.pageEdit) return input;
  const chat = input.groupId ? { groupId: input.groupId } : { botId: input.botId };
  const page = await ownedPage(deps.prisma, actor, input.pageEdit.pageId, chat);
  const consent = await aiConsentStatus(deps, actor, { ...chat, uses: ["model", "memory"] });
  if (consent.recipients.some((recipient) => !recipient.allowed))
    throw new ClientError("FORBIDDEN", AI_CONSENT_REQUIRED, "AI_CONSENT_REQUIRED");
  return page.groupId && page.botId
    ? { ...input, mentions: [...(input.mentions ?? []), { kind: "bot", id: page.botId }] }
    : input;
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
 * The commented places as they are in the page now. When one of them is gone or has changed,
 * nothing is sent.
 */
export async function resolvePageEdit(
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
  const marks = pageSourceMarks(version?.source ?? "");
  const spots = edit.spots.map((spot) => {
    const found = findPageSpot(marks, spot);
    if (!found) throw new PageSpotsChangedError();
    return { ...spot, start: found.start, end: found.end };
  });
  return { kind: "page_edit", pageId: page.id, version: page.currentVersion, spots };
}
