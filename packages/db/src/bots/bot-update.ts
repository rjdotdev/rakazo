import type { Actor } from "@rakazo/contracts";
import { CHECK_IN_FIELDS, CHECK_IN_INTERVAL_DAYS, checkInFrequencyOf } from "@rakazo/contracts";
import { displayName, runStatusSources } from "@rakazo/core";
import { getLogger } from "@rakazo/logging";
import { expireComputerExecutionLeases } from "../computers/computers.js";
import type { Bot, Prisma, PrismaClient } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { cancelRunsInTransaction } from "../runs/cancel-runs.js";
import { refuseLockedModelChange } from "../spaces/space-policy.js";
import {
  appendEventInTransaction,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  transientRunEventsWhere,
} from "../threads/events.js";
import { STRATEGIC_INITIATIVE_NONCE_PREFIX } from "../threads/thread-ask.js";
import { releaseUnreadHandovers } from "../threads/thread-steering.js";
import { writeBotInstructions } from "./bot-instructions.js";
import { assertBotIdleForModeSwitch, assertCanChangeLockedBot } from "./member-threads.js";

type AppendEvent = typeof appendEventInTransaction;

const DAY_MS = 86_400_000;

async function stopCheckInRuns(
  tx: Prisma.TransactionClient,
  botId: string,
  onlyWhenAnotherWithin?: Date,
) {
  const now = new Date();
  const inFlight = await tx.run.findMany({
    where: {
      botId,
      trigger: "routine",
      clientNonce: { startsWith: `${STRATEGIC_INITIATIVE_NONCE_PREFIX}:` },
      status: runStatusSources("cancelled"),
    },
    select: {
      id: true,
      taskId: true,
      userId: true,
      spaceId: true,
      threadId: true,
      status: true,
      leaseExpiresAt: true,
    },
  });
  const recent = onlyWhenAnotherWithin
    ? await tx.run.findMany({
        where: {
          botId,
          trigger: "routine",
          clientNonce: { startsWith: `${STRATEGIC_INITIATIVE_NONCE_PREFIX}:` },
          id: { notIn: inFlight.map((run) => run.id) },
          OR: [{ status: { not: "cancelled" } }, { firstResponseAt: { not: null } }],
          createdAt: { gt: onlyWhenAnotherWithin },
        },
        select: { id: true },
      })
    : [];
  const cancelled = await cancelRunsInTransaction(
    tx,
    onlyWhenAnotherWithin && recent.length === 0 ? [] : inFlight,
    now,
  );
  if (cancelled.length === 0) return cancelled;
  const idle = cancelled
    .filter(
      (run) =>
        (run.status !== "leased" && run.status !== "running") ||
        !run.leaseExpiresAt ||
        run.leaseExpiresAt <= now,
    )
    .map((run) => run.id);
  if (idle.length) await expireComputerExecutionLeases(tx, { runId: { in: idle } });
  for (const run of cancelled) await releaseUnreadHandovers(tx, run.id);
  await tx.event.deleteMany({
    where: { runId: { in: cancelled.map((run) => run.id) }, ...transientRunEventsWhere() },
  });
  return cancelled;
}

/**
 * When profile labels or instructions change, write `bot.updated` in the same
 * transaction so clients can refresh after every successful write.
 * Realtime notify stays best-effort after commit.
 */
export async function commitBotUpdate(
  options: {
    prisma: PrismaClient;
    notify: (threadId: string, seq: number) => Promise<void>;
    actor?: Pick<Actor, "spaceId" | "userId">;
    spaceId: string;
    threadId: string;
    botId: string;
    data: Omit<Prisma.BotUncheckedUpdateInput, "instructions"> & { instructions?: string };
    emitBotUpdated: boolean;
    expectedInstructions?: string;
    expectedDisabledBuiltinTools?: string[];
    expectedModel?: Pick<Bot, "modelProvider" | "modelId" | "modelCredentialId" | "thinkingLevel">;
    /** Write only while these settings hold; otherwise Prisma throws P2025. */
    expectedSettings?: Partial<
      Pick<
        Bot,
        | "modelProvider"
        | "modelId"
        | "thinkingLevel"
        | "autoSpeak"
        | "voiceId"
        | "avatarSet"
        | "avatarSetPinned"
        | "color"
      >
    >;
    /**
     * Write only while the owner's default avatar set still equals this value, read
     * under FOR SHARE before the thread lock. A newer save of the default either
     * landed first (this update returns null and that save's pass owns the bot) or
     * waits for this transaction and lists its write before styling anything.
     */
    expectedUserAvatarSet?: { userId: string; botAvatarSet: string };
    instructionRestore?: { versionId: string; undo?: boolean };
    reason?: string;
    /**
     * Runs in a mode switch's transaction; what it returns runs once the switch has committed.
     */
    onModeSwitch?: (tx: Prisma.TransactionClient) => Promise<(() => Promise<void>) | undefined>;
  },
  appendEvent: AppendEvent = appendEventInTransaction,
): Promise<{ id: string; name: string; description: string } | null> {
  const setsModel = options.data.modelProvider != null || options.data.modelId != null;
  const refuseLockedModel = (tx: Prisma.TransactionClient) =>
    setsModel
      ? refuseLockedModelChange(tx, options.spaceId, options.botId, options.data)
      : undefined;
  if (options.data.modelProvider !== undefined && options.data.modelCredentialId === undefined) {
    const current = await options.prisma.bot.findUnique({
      where: { id: options.botId },
      select: { modelProvider: true, modelId: true, modelCredentialId: true },
    });
    const after = botModelCredentialAfter(current, {
      modelProvider: options.data.modelProvider as string | null,
      modelId: (options.data.modelId ?? null) as string | null,
    });
    // Written only when it changes, so resending the model never restores an older connection.
    if (after !== (current?.modelCredentialId ?? null)) {
      options = { ...options, data: { ...options.data, modelCredentialId: after } };
    }
  }
  if (typeof options.data.name === "string") {
    options = {
      ...options,
      data: { ...options.data, name: displayName(options.data.name, "") },
    };
  }
  const where: Prisma.BotWhereUniqueInput = {
    id: options.botId,
    ...options.expectedSettings,
    ...(options.expectedModel ? { AND: options.expectedModel } : {}),
    ...(options.expectedDisabledBuiltinTools
      ? { disabledBuiltinTools: { equals: options.expectedDisabledBuiltinTools } }
      : {}),
  };
  if (
    !options.emitBotUpdated &&
    options.data.conversationMode === undefined &&
    options.data.instructions === undefined &&
    !options.instructionRestore
  ) {
    const write = (db: Pick<PrismaClient, "bot">) =>
      db.bot.update({
        where,
        data: options.data,
        select: { id: true, name: true, description: true },
      });
    const { actor } = options;
    if (!actor && !setsModel) return write(options.prisma);
    return options.prisma.$transaction(async (tx) => {
      if (actor) await assertCanChangeLockedBot(tx, actor, options.botId);
      if (setsModel) await refuseLockedModel(tx);
      return write(tx);
    });
  }

  const { instructions, ...data } = options.data;
  const committed = await options.prisma.$transaction(async (tx) => {
    // The owner's share lock comes first: a timezone save holds the user row while it
    // moves routines, and a routine wake inserts a task whose foreign key waits for the
    // thread, so thread → user closes a cycle user → routines → thread around this write.
    if (options.expectedUserAvatarSet) {
      const [owner] = await tx.$queryRaw<Array<{ botAvatarSet: string | null }>>`
        SELECT "botAvatarSet" FROM "user" WHERE id = ${options.expectedUserAvatarSet.userId} FOR SHARE`;
      if (owner?.botAvatarSet !== options.expectedUserAvatarSet.botAvatarSet) return null;
    }
    // Event appends also lock the thread; all writers take threads (in stable id order) before
    // the bot row. Locking every chat thread of this bot (its shared chat plus members' private
    // chats) lets bot.updated reach every member subscribed to a private chat as well.
    const forAllBotThreads = <T>(fn: () => Promise<T>) =>
      currentDbContext()?.kind === "tenant"
        ? runAsSystemInTransaction(tx, "bot.updated fanout to bot threads", fn)
        : fn();
    const lockedThreads = await forAllBotThreads(
      () =>
        tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM threads
        WHERE "spaceId" = ${options.spaceId}
          AND (id = ${options.threadId} OR "botId" = ${options.botId} OR "memberBotId" = ${options.botId})
        ORDER BY id ASC
        FOR UPDATE`,
    );
    const targetThreadIds =
      Array.isArray(lockedThreads) && lockedThreads.length > 0
        ? [...new Set(lockedThreads.map((row) => row.id))]
        : [options.threadId];
    if (options.actor)
      await assertCanChangeLockedBot(
        tx,
        options.actor,
        options.botId,
        data.conversationMode !== undefined,
      );
    let afterModeSwitch: (() => Promise<void>) | undefined;
    if (data.conversationMode !== undefined) {
      await assertBotIdleForModeSwitch(tx, options.botId);
      afterModeSwitch = await options.onModeSwitch?.(tx);
    }
    await refuseLockedModel(tx);
    if (typeof instructions === "string" || options.instructionRestore) {
      await writeBotInstructions(tx, {
        botId: options.botId,
        instructions,
        reason: options.instructionRestore ? "Restore" : (options.reason ?? "Manual edit"),
        expectedInstructions: options.expectedInstructions,
        ...options.instructionRestore,
      });
    }
    const touchesCheckIns = CHECK_IN_FIELDS.some((key) => data[key] !== undefined);
    const before = touchesCheckIns
      ? await tx.bot.findUniqueOrThrow({
          where: { id: options.botId },
          select: {
            checkInFrequency: true,
            checkInTone: true,
            checkInRaise: true,
            checkInSkip: true,
          },
        })
      : null;
    const { userId: ownerId, ...updated } = await tx.bot.update({
      where,
      data,
      select: { id: true, name: true, description: true, userId: true },
    });
    const changed = (key: (typeof CHECK_IN_FIELDS)[number]) =>
      data[key] !== undefined && data[key] !== before?.[key];
    const frequencyChanged = changed("checkInFrequency");
    const stoppedCheckIns =
      data.dailyCheckIns === false ||
      changed("checkInTone") ||
      changed("checkInRaise") ||
      changed("checkInSkip")
        ? await stopCheckInRuns(tx, options.botId)
        : frequencyChanged
          ? await stopCheckInRuns(
              tx,
              options.botId,
              new Date(
                Date.now() -
                  CHECK_IN_INTERVAL_DAYS[checkInFrequencyOf(data.checkInFrequency as string)] *
                    DAY_MS,
              ),
            )
          : [];
    // A shared bot's chat reaches only its owner's chat app, so members' links end with their
    // private chats.
    if (data.conversationMode === "shared") {
      const members = { botId: options.botId, userId: { not: ownerId } };
      await tx.messagingLinkCode.deleteMany({ where: members });
      await tx.messagingIdentity.deleteMany({ where: members });
    }
    const notified = await forAllBotThreads(async () => {
      const results: Array<{ threadId: string; seq: number }> = [];
      for (const run of stoppedCheckIns) {
        const event = await appendEvent(tx, {
          spaceId: options.spaceId,
          threadId: run.threadId,
          botId: options.botId,
          type: "run.cancelled",
          runId: run.id,
          payload: { reason: "check_in_preferences_changed" },
        });
        results.push({ threadId: run.threadId, seq: event.seq });
      }
      for (const threadId of targetThreadIds) {
        const event = await appendEvent(tx, {
          spaceId: options.spaceId,
          threadId,
          botId: options.botId,
          type: "bot.updated",
          payload: {
            botId: updated.id,
            name: updated.name,
            description: updated.description,
          },
        });
        results.push({ threadId, seq: event.seq });
      }
      return results;
    });
    return { updated, notified, afterModeSwitch };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);

  if (!committed) return null;
  await Promise.all(
    committed.notified.map(({ threadId, seq }) =>
      options.notify(threadId, seq).catch((error) => {
        getLogger().error("bot.updated realtime notification", error);
      }),
    ),
  );
  // Member computers go after the chats have moved, so a slow teardown never holds them back.
  await committed.afterModeSwitch?.();
  return committed.updated;
}

/**
 * The connection a bot's model keeps after a write: the one it names, else the saved one while
 * the model stays the same. A new model drops it.
 */
export function botModelCredentialAfter(
  current: {
    modelProvider: string | null;
    modelId: string | null;
    modelCredentialId: string | null;
  } | null,
  next: { modelProvider: string | null; modelId: string | null; modelCredentialId?: string | null },
): string | null {
  if (next.modelCredentialId !== undefined) return next.modelCredentialId;
  return current?.modelProvider === next.modelProvider && current.modelId === next.modelId
    ? current.modelCredentialId
    : null;
}

export function botProfileLabelsChanged(input: {
  name?: unknown;
  description?: unknown;
  color?: unknown;
  avatarSet?: unknown;
}): boolean {
  return (
    input.name !== undefined ||
    input.description !== undefined ||
    input.color !== undefined ||
    input.avatarSet !== undefined
  );
}
