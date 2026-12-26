import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { isPrivateBot } from "@rakazo/db";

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

class HiddenVersionError extends ClientError {
  constructor() {
    super(
      "FORBIDDEN",
      "This file has a version from a bot you cannot see, so you cannot delete it.",
    );
    this.name = "HiddenVersionError";
  }
}

/** Another bot of a group can add a version to a file, also while someone deletes the others. */
export async function assertSeesEveryVersion(
  prisma: Pick<PrismaClient, "artifact">,
  family: Prisma.ArtifactWhereInput,
  visibility: Prisma.ArtifactWhereInput[],
) {
  if (await prisma.artifact.count({ where: { ...family, NOT: { AND: visibility } } }))
    throw new HiddenVersionError();
}
