import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { canEditBotRecord, isPrivateBot, safeIsSpaceOwner } from "@rakazo/db";

type ArtifactOwner = Pick<Actor, "spaceId" | "userId">;

export async function sideUpload(
  db: Pick<PrismaClient, "thread">,
  actor: ArtifactOwner,
  input: { botId: string; expectedThreadId?: string; groupId?: string },
) {
  if (!input.expectedThreadId || input.groupId) return false;
  return Boolean(
    await db.thread.findFirst({
      where: {
        id: input.expectedThreadId,
        spaceId: actor.spaceId,
        memberUserId: actor.userId,
        sideChatOfMessage: {
          thread: {
            OR: [{ botId: input.botId }, { memberBotId: input.botId, memberUserId: actor.userId }],
          },
        },
      },
      select: { id: true },
    }),
  );
}

export async function uploadMember(
  db: PrismaClient,
  actor: ArtifactOwner,
  input: { botId: string; expectedThreadId?: string },
) {
  return (await sideUpload(db, actor, input))
    ? actor.userId
    : privateMemberFor(db, actor, input.botId);
}

export async function privateMemberFor(
  prisma: Pick<PrismaClient, "bot">,
  actor: ArtifactOwner,
  botId: string,
): Promise<string | null> {
  const bot = await prisma.bot.findFirst({
    where: { id: botId, spaceId: actor.spaceId },
    select: { conversationMode: true },
  });
  return bot && isPrivateBot(bot) ? actor.userId : null;
}

/** As privateMemberFor, holding the bot row so a mode switch waits for the upload to commit. */
export async function lockedPrivateMember(
  tx: Prisma.TransactionClient,
  actor: ArtifactOwner,
  botId: string,
): Promise<string | null> {
  const [bot] = await tx.$queryRaw<Array<{ conversationMode: string }>>`
    SELECT "conversationMode" FROM bots WHERE id = ${botId} AND "spaceId" = ${actor.spaceId}
    FOR SHARE`;
  return bot && isPrivateBot(bot) ? actor.userId : null;
}

class FileFromOtherBotError extends ClientError {
  constructor() {
    super(
      "FORBIDDEN",
      "You cannot delete this file: a bot you cannot change made it or one of its versions.",
    );
    this.name = "FileFromOtherBotError";
  }
}

/**
 * A file goes with all its versions, so only who may change the bot of each deletes it. Another bot
 * of a group can add one, also while someone deletes the others. A member's private files are theirs.
 */
export async function assertCanDeleteFile(
  prisma: Pick<Prisma.TransactionClient, "bot" | "spaceMember">,
  actor: ArtifactOwner,
  versions: Prisma.ArtifactWhereInput,
) {
  const bots = await prisma.bot.findMany({
    where: { artifacts: { some: { ...versions, memberUserId: null } } },
    select: {
      userId: true,
      conversationMode: true,
      access: true,
      spaceRole: true,
      members: { where: { userId: actor.userId }, select: { role: true } },
    },
  });
  const spaceOwner = await safeIsSpaceOwner(prisma, actor);
  if (bots.some((bot) => !canEditBotRecord(bot, actor.userId, spaceOwner, bot.members[0]?.role)))
    throw new FileFromOtherBotError();
}
