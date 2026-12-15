import { randomUUID } from "node:crypto";
import type { Actor } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { recordAuditEventInTransaction } from "../account/audit-events.js";
import { isOwnerRole } from "../billing/billing.js";
import {
  assertComputerQuotaForHandover,
  computerScopeKey,
  userControlHeldBy,
} from "../computers/computers.js";
import type { PrismaClient } from "../database/client.js";
import { Prisma } from "../database/client.js";
import { runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import {
  THREAD_LOCK_TRANSACTION_OPTIONS,
  withTransactionRetry,
} from "../database/transaction-retry.js";
import { lockSpacePolicy, readSpacePolicy } from "../spaces/space-policy.js";
import { lockSpaceDeletion } from "../spaces/spaces.js";
import { appendEventInTransaction } from "../threads/events.js";
import { handOverThreads } from "../threads/thread-handover.js";
import { activeRunStatuses } from "../threads/thread-listing.js";
import { isPrivateBot } from "./member-threads.js";
import { handedOverRoutine } from "./routine-handover.js";

class BotRecipientError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Choose someone who is an active member of this Space.");
  }
}

class BotTransferLockedError extends ClientError {
  constructor() {
    super("FORBIDDEN", "Only this Space's owner can give a bot to a member here.");
  }
}

class ArchivedBotTransferError extends ClientError {
  constructor() {
    super("CONFLICT", "Restore this bot before handing it to someone else.");
  }
}

class BotBusyError extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "This bot is still working for its owner. Let that finish or stop it, then try again.",
    );
  }
}

class BotTakeoverError extends ClientError {
  constructor() {
    super("FORBIDDEN", "Ask the bot's owner to hand it to you.");
  }
}

class BotOwnerRequiredError extends ClientError {
  constructor() {
    super("FORBIDDEN", "Only the bot's owner or a Space owner can hand it to someone else.");
  }
}

type BotOwnershipTransfer =
  | { changed: false }
  | {
      changed: true;
      /** `bot.updated` written to each of the bot's chats, to announce once committed. */
      events: Array<{ threadId: string; seq: number }>;
      /** The last owner's hold on its own computer's screen, ended here, to release once committed. */
      heldControl: { computerId: string; leaseId: string } | null;
    };

export async function transferBotOwnership(
  prisma: PrismaClient,
  actor: Pick<Actor, "spaceId" | "userId">,
  input: { botId: string; toUserId: string },
): Promise<BotOwnershipTransfer> {
  const { spaceId } = actor;
  return withTransactionRetry(() =>
    prisma.$transaction(
      async (tx) => {
        // Taken as departures take it, so a member leaving or being removed waits for this.
        await lockSpaceDeletion(tx, spaceId);
        // A policy saved meanwhile waits, so the bot never reaches a member it just barred.
        await lockSpacePolicy(tx, spaceId);
        // Bots, chats and routines are tenant rows; this moves them between people.
        return runAsSystemInTransaction(
          tx,
          "hand a bot to another member of its Space",
          async () => {
            // Held until commit, so a deactivation lands before this (and is refused) or after it.
            // The user row comes before threads, as bot updates take them.
            const [recipient] = await tx.$queryRaw<Array<{ deactivatedAt: Date | null }>>`
            SELECT "deactivatedAt" FROM "user" WHERE id = ${input.toUserId} FOR SHARE`;
            // Threads before the bot row, as every writer of both takes them.
            const threads = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM threads
            WHERE "spaceId" = ${spaceId} AND ("botId" = ${input.botId} OR "memberBotId" = ${input.botId})
            ORDER BY id ASC
            FOR UPDATE`;
            const [bot] = await tx.$queryRaw<
              Array<{
                userId: string;
                archivedAt: Date | null;
                name: string;
                description: string;
                conversationMode: string;
                computerId: string | null;
                webhookSecretId: string | null;
              }>
            >`
            SELECT "userId", "archivedAt", name, description, "conversationMode", "computerId",
              "webhookSecretId"
            FROM bots
            WHERE id = ${input.botId} AND "spaceId" = ${spaceId}
            FOR UPDATE`;
            if (!bot) throw new IsolationError();
            const members = await tx.spaceMember.findMany({
              where: { spaceId, userId: { in: [actor.userId, input.toUserId] } },
              select: { userId: true, role: true },
            });
            const acting = members.find((member) => member.userId === actor.userId);
            if (!acting) throw new IsolationError();
            const actingOwner = isOwnerRole(acting.role);
            if (bot.userId !== actor.userId && !actingOwner) throw new BotOwnerRequiredError();
            if (bot.userId === input.toUserId) return { changed: false };
            if (input.toUserId === actor.userId) throw new BotTakeoverError();
            if (bot.archivedAt) throw new ArchivedBotTransferError();
            const receiving = members.find((member) => member.userId === input.toUserId);
            if (!receiving || !recipient || recipient.deactivatedAt) throw new BotRecipientError();
            if (
              !actingOwner &&
              !isOwnerRole(receiving.role) &&
              !(await readSpacePolicy(tx, spaceId)).membersCreateBots
            ) {
              throw new BotTransferLockedError();
            }
            const from = bot.userId;
            const to = input.toUserId;
            // Runs and queued follow-ups the last owner started on it act as them, as its owner.
            const [running, queued] = await Promise.all([
              tx.run.count({
                where: { botId: input.botId, userId: from, status: { in: activeRunStatuses } },
              }),
              tx.steeringMessage.count({
                where: { botId: input.botId, userId: from, claimedAt: null },
              }),
            ]);
            if (running + queued > 0) throw new BotBusyError();
            // A computer of its own goes with it, also one kept while it uses the Team Computer,
            // and counts toward the new owner's limit while in use. A Team Computer is kept for
            // the Space's owner whoever made the bot, so it stays as it is.
            const ownKey = computerScopeKey({
              mode: "dedicated",
              spaceId,
              userId: from,
              botId: input.botId,
            });
            const [computer] = await tx.$queryRaw<Array<{ id: string }>>`
              SELECT id FROM computers WHERE "scopeKey" = ${ownKey} AND "userId" = ${from}
              FOR UPDATE`;
            let heldControl: { computerId: string; leaseId: string } | null = null;
            if (computer) {
              if (computer.id === bot.computerId) await assertComputerQuotaForHandover(tx, to);
              // A screen the last owner holds is no longer theirs to drive. Found before the
              // computer changes hands, since a lease with no holder recorded is its owner's.
              const held = await tx.computer.findFirst({
                where: { id: computer.id, controlHolder: "user", ...userControlHeldBy(from) },
                select: { controlLeaseId: true },
              });
              await tx.computer.update({
                where: { id: computer.id },
                data: {
                  userId: to,
                  ...(held && { controlLeaseExpiresAt: new Date(), controlUserId: from }),
                },
              });
              if (held?.controlLeaseId) {
                heldControl = { computerId: computer.id, leaseId: held.controlLeaseId };
              }
            }
            await tx.bot.update({
              where: { id: input.botId },
              data: {
                userId: to,
                // Webhook runs act as the owner, so the last owner's key stops; the new owner makes
                // their own. Browser routing went through the last owner's device and consent.
                webhookSecretId: null,
                browserEgress: { revision: randomUUID() },
              },
            });
            if (bot.webhookSecretId) {
              await tx.secret.deleteMany({
                where: { id: bot.webhookSecretId, kind: "webhook", spaceId },
              });
            }
            // Its own chat follows it; members' private chats with it stay theirs.
            await handOverThreads(
              prisma,
              tx,
              { spaceId, botId: input.botId, memberUserId: null, userId: from },
              to,
            );
            // A routine made in a group chat stays with its maker, who is still in the group.
            const routines = await tx.routine.updateMany({
              where: {
                spaceId,
                botId: input.botId,
                userId: from,
                memberUserId: null,
                OR: [{ threadId: null }, { thread: { groupId: null } }],
              },
              data: handedOverRoutine(to),
            });
            // The last owner's private chat with a private bot stays theirs, as every member's does.
            // Its routines ran as the owner's, so they stop there and stay theirs to turn back on.
            await tx.routine.updateMany({
              where: { spaceId, botId: input.botId, userId: from, memberUserId: from },
              data: { active: false, nextRunAt: null, resumeOnRestore: false },
            });
            // A channel the last owner pointed at this bot answers as their workspace's own bot
            // again, as when a bot is deleted. A workspace whose own bot this is goes quiet: it
            // answers only for a bot its member owns.
            const workspaces = await tx.messagingInstallation.findMany({
              where: { spaceId, userId: from, botId: { not: input.botId } },
              select: { id: true, provider: true, workspaceId: true, botId: true },
            });
            for (const workspace of workspaces) {
              await tx.externalConversation.updateMany({
                where: {
                  provider: workspace.provider,
                  workspaceId: workspace.workspaceId,
                  botId: input.botId,
                  externalKey: { startsWith: `${workspace.id}:` },
                },
                data: { botId: workspace.botId },
              });
            }
            // A shared bot's chat reaches only its owner's chat app, so the last owner's link ends.
            // Each member's link to their own private chat stays theirs.
            if (!isPrivateBot(bot)) {
              const lastOwner = { botId: input.botId, userId: from };
              await tx.messagingLinkCode.deleteMany({ where: lastOwner });
              await tx.messagingIdentity.deleteMany({ where: lastOwner });
            }
            await recordAuditEventInTransaction(tx, {
              action: "bot.ownership.transferred",
              actor: { type: "user", id: actor.userId },
              spaceId,
              target: { type: "bot", id: input.botId, label: bot.name },
              metadata: { fromUserId: from, toUserId: to, routinesMoved: routines.count },
            });
            const events: Array<{ threadId: string; seq: number }> = [];
            for (const thread of threads) {
              const event = await appendEventInTransaction(tx, {
                spaceId,
                threadId: thread.id,
                botId: input.botId,
                type: "bot.updated",
                payload: { botId: input.botId, name: bot.name, description: bot.description },
              });
              events.push({ threadId: thread.id, seq: event.seq });
            }
            return { changed: true, events, heldControl };
          },
        );
      },
      {
        ...THREAD_LOCK_TRANSACTION_OPTIONS,
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    ),
  );
}
