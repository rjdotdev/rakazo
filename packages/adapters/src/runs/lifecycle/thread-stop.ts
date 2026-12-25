import type { JobPublisher, SandboxProvider } from "@rakazo/adapter-kit";
import type { Actor, MessageBlock } from "@rakazo/contracts";
import { BACKGROUND_HELPER_TRIGGER, parseMessagingCommand, runStatusSources } from "@rakazo/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import {
  appendEventInTransaction,
  cancelRunsInTransaction,
  clearEndedRunState,
  continueUnansweredSteering,
  conversationRunsWhere,
  createThreadMessageInTransaction,
  expireComputerExecutionLeases,
  THREAD_LOCK_TRANSACTION_OPTIONS,
  transientRunEventsWhere,
  withTransactionRetry,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";
import { enqueueCloudAgent } from "../../cloud-agents/cloud-agent-service.js";
import { screenLeaseIdForRun } from "../../computers/computer-execution-lease.js";
import { cancelComputerRunWork } from "../../computers/computer-idle.js";
import { toComputerRef } from "../../computers/screens/computer-support.js";
import { returnHelperOutcome } from "../../tasks/background-helpers.js";
import { wakeRun } from "../wakeups/wake-run.js";
import { startNextRunWaitingOnChat } from "./chat-wait.js";
import { lockDelegatedWork } from "./delegated-work.js";

type StopTarget =
  | { kind: "bot"; botId: string; threadId: string }
  | { kind: "group"; memberBotIds: string[]; threadId: string };

/** A bare "stop" or "stop now" with nothing attached: the owner's Stop, sent as text. */
export function isStopMessage(input: {
  text?: string;
  artifactIds?: string[];
  pointSources?: readonly unknown[];
}) {
  return (
    !input.artifactIds?.length &&
    !input.pointSources?.length &&
    parseMessagingCommand(input.text ?? "") === "stop"
  );
}

export const STOPPED_BY_MESSAGE_NOTE = "Stopped. Anything already done stays done.";

/** Stop could not reach the work this chat handed on, and ended only the chat's own. */
export const STOPPED_ONLY_HERE_NOTE =
  'Stopped in this chat only. Work given to other bots may still be running. Send "stop" again.';

export function stoppedRoutineNote(routineName: string) {
  return `Stopped the routine "${routineName}".`;
}

/** A helper card's message, or the specific run selected in the routines list. */
type StopScope = string | { routineId: string; runId: string };

const stopRunSelect = {
  id: true,
  taskId: true,
  botId: true,
  userId: true,
  spaceId: true,
  threadId: true,
  trigger: true,
  sourceMessageId: true,
  routineId: true,
  routine: { select: { name: true } },
} as const;

export async function stopThreadRuns(
  deps: {
    prisma: PrismaClient;
    sandbox: SandboxProvider;
    events: ThreadEvents;
    jobs: Pick<JobPublisher, "enqueue">;
  },
  actor: Actor,
  target: StopTarget,
  scope?: StopScope,
) {
  const cancel = (onlyHere?: boolean) =>
    deps.prisma.$transaction(
      cancelThreadRuns(actor, target, undefined, scope, onlyHere),
      THREAD_LOCK_TRANSACTION_OPTIONS,
    );
  await finishThreadStop(deps, actor, await (scope ? cancel() : stopAtLeastHere(cancel)));
}

/**
 * Runs Stop's transaction again after a deadlock: it locks its own chat before the ones it handed
 * work to, so it can meet a delivery halfway. When it still fails, ends the chat's own work alone.
 */
export async function stopAtLeastHere<T>(stop: (onlyHere: boolean) => Promise<T>) {
  try {
    return await withTransactionRetry(() => stop(false));
  } catch (error) {
    getLogger().error("stop handed-on work", error);
    return withTransactionRetry(() => stop(true));
  }
}

/**
 * Stop's database half, run in the caller's transaction: cancels the thread's active runs, the
 * background helpers it started and the work it handed on for this person, and clears its pending
 * steering under the thread lock. `note` says so in the chat when anything was cancelled. A scope
 * limits Stop to the named helper or routine run. `onlyHere` leaves the handed-on work alone and
 * always says so; see stopAtLeastHere. Call finishThreadStop after commit.
 */
export function cancelThreadRuns(
  actor: Pick<Actor, "spaceId" | "userId">,
  target: StopTarget,
  note?: { botId: string; always?: boolean },
  scope?: StopScope,
  onlyHere = false,
) {
  // Background helpers this chat started work in threads of their own.
  const helpers = {
    trigger: BACKGROUND_HELPER_TRIGGER,
    sourceMessage: { threadId: target.threadId },
  };
  const botIds = target.kind === "bot" ? [target.botId] : target.memberBotIds;
  const helperMessageId = typeof scope === "string" ? scope : undefined;
  const routineRun = typeof scope === "object" ? scope : undefined;
  const work = helperMessageId
    ? { ...helpers, sourceMessageId: helperMessageId }
    : routineRun
      ? {
          spaceId: actor.spaceId,
          threadId: target.threadId,
          id: routineRun.runId,
          routineId: routineRun.routineId,
        }
      : conversationRunsWhere(target.threadId);
  return async (tx: Prisma.TransactionClient) => {
    await tx.$queryRaw`SELECT id FROM threads WHERE id = ${target.threadId} FOR UPDATE`;
    const handedOn =
      scope || onlyHere
        ? { runs: [], agents: [] }
        : await lockDelegatedWork(tx, actor, target.threadId);
    const handedOnIds = handedOn.runs.map((run) => run.id);
    const where = {
      ...(handedOnIds.length ? { OR: [work, { id: { in: handedOnIds } }] } : work),
      status: runStatusSources("cancelled"),
    };
    const stoppedAt = new Date();
    const cancelled = routineRun
      ? await cancelRunsInTransaction(
          tx,
          await tx.run.findMany({ where, select: stopRunSelect }),
          stoppedAt,
        )
      : await tx.run.updateManyAndReturn({
          where,
          data: { status: "cancelled", completedAt: stoppedAt },
          select: stopRunSelect,
        });
    const ids = cancelled.map((run) => run.id);
    if (!routineRun) await clearEndedRunState(tx, ids);
    if (!scope) {
      await tx.steeringMessage.deleteMany({
        where: {
          botId: { in: botIds },
          message: { threadId: target.threadId },
        },
      });
    }
    for (const { id, generation } of handedOn.agents) {
      await tx.cloudAgent.updateMany({
        where: { id, generation, status: "running" },
        // The agent's next poll cancels it. A generation already woken for starts no turn.
        data: {
          cancelRequested: true,
          wakeGeneration: generation,
          version: { increment: 1 },
          nextPollAt: stoppedAt,
        },
      });
    }
    // Snapshot teardown coordinates before commit. Once cancellation becomes
    // visible, a worker can release its lease immediately; a later lookup would
    // then miss the sandbox work this request must stop.
    const leases = ids.length
      ? await tx.computerExecutionLease.findMany({
          where: { runId: { in: ids } },
          select: { computerId: true, botId: true, runId: true, fence: true },
        })
      : [];
    const computers = leases.length
      ? await tx.computer.findMany({
          where: { id: { in: [...new Set(leases.map((lease) => lease.computerId))] } },
          select: { id: true, homeKey: true, kind: true, providerRef: true },
        })
      : [];
    // One terminal event per cancelled run, in the same commit as the status
    // flip and the progress purge below. Other clients learn the run ended, and
    // the fresh seq keeps max(seq) above every deleted progress row so a client
    // whose cursor pointed at one never discards later refreshes as stale.
    // Not for a helper in a thread of its own: in the chat it would read as the bot stopping,
    // and the helper's card update tells the chat instead.
    const eventSeqs = new Map<string, number>();
    for (const run of cancelled) {
      if (run.trigger === BACKGROUND_HELPER_TRIGGER) continue;
      const event = await appendEventInTransaction(tx, {
        spaceId: actor.spaceId,
        threadId: run.threadId,
        botId: run.botId,
        type: "run.cancelled",
        runId: run.id,
        payload: {},
      });
      eventSeqs.set(run.threadId, event.seq);
    }
    const named = (run: (typeof cancelled)[number]) =>
      run.trigger === "routine" && run.routine && run.routineId ? run.routine.name : undefined;
    const routineNotes = [
      ...new Map(
        cancelled.flatMap((run) => {
          const name = named(run);
          return name
            ? [[run.routineId, { botId: run.botId, text: stoppedRoutineNote(name) }] as const]
            : [];
        }),
      ).values(),
    ];
    const stopText = onlyHere ? STOPPED_ONLY_HERE_NOTE : STOPPED_BY_MESSAGE_NOTE;
    const saysStopped =
      note && (note.always || handedOn.agents.length || cancelled.some((run) => !named(run)));
    const notes = [
      ...routineNotes,
      ...(onlyHere || saysStopped ? [{ botId: note?.botId ?? botIds[0]!, text: stopText }] : []),
    ];
    for (const { botId, text } of notes) {
      const blocks: MessageBlock[] = [{ kind: "meta", text }];
      const message = await createThreadMessageInTransaction(tx, {
        threadId: target.threadId,
        role: "system",
        blocks,
        botId,
      });
      const event = await appendEventInTransaction(tx, {
        spaceId: actor.spaceId,
        threadId: target.threadId,
        botId,
        type: "thread.message.created",
        payload: { messageId: message.id, role: "system", blocks },
      });
      eventSeqs.set(target.threadId, event.seq);
    }
    if (ids.length) {
      await tx.event.deleteMany({
        where: {
          ...transientRunEventsWhere(),
          runId: { in: ids },
        },
      });
    }
    // A person's message waiting on a handed-on run still gets its turn in that chat.
    const continuationRunIds: string[] = [];
    const handedOnRuns = cancelled.filter((run) => handedOnIds.includes(run.id));
    for (const run of handedOnRuns) {
      const next = await continueUnansweredSteering(tx, run);
      if (next) continuationRunIds.push(next);
    }
    return {
      /** What a chat outside the app is told; null when there was nothing to stop. */
      answer: onlyHere || ids.length + handedOn.agents.length > 0 ? stopText : null,
      runIds: ids,
      computers,
      leases,
      eventSeqs,
      continuationRunIds,
      handedOnRuns,
      agents: handedOn.agents,
      stoppedHelpers: cancelled.filter((run) => run.trigger === BACKGROUND_HELPER_TRIGGER),
    };
  };
}

/** Stop's after-commit half: wakes subscribers, settles stopped helpers' cards, and tears down the cancelled runs' computer work. */
export async function finishThreadStop(
  deps: {
    prisma: PrismaClient;
    sandbox: SandboxProvider;
    events: Pick<ThreadEvents, "notify" | "publishSpaceChange">;
    jobs: Pick<JobPublisher, "enqueue">;
  },
  actor: Pick<Actor, "spaceId" | "userId">,
  {
    runIds,
    computers,
    leases,
    eventSeqs,
    continuationRunIds,
    handedOnRuns,
    agents,
    stoppedHelpers,
  }: Awaited<ReturnType<ReturnType<typeof cancelThreadRuns>>>,
) {
  // The events are durable; subscribers refetch from their persisted cursor.
  for (const [threadId, seq] of eventSeqs) await deps.events.notify(threadId, seq);
  for (const { id } of agents) await enqueueCloudAgent(deps, id);
  if (runIds.length > 0) await deps.events.publishSpaceChange?.(actor.spaceId, "runs");
  for (const helper of stoppedHelpers) {
    await returnHelperOutcome(deps, helper, { status: "stopped", text: "" }).catch((error) => {
      getLogger().error("stopped helper card", error);
    });
  }
  // Keep the DB lease until after teardown so a replacement run cannot claim the
  // screen while we still need the cancelled run's screenLeaseId to release it.
  const computerById = new Map(computers.map((computer) => [computer.id, computer]));
  const teardownTargets: Array<{
    computer: (typeof computers)[number];
    botId: string;
    runId: string;
    lease: (typeof leases)[number];
  }> = [];
  const seenTargets = new Set<string>();
  for (const lease of leases) {
    const computer = computerById.get(lease.computerId);
    if (!computer) continue;
    const key = `${computer.id}:${lease.runId}`;
    if (seenTargets.has(key)) continue;
    seenTargets.add(key);
    teardownTargets.push({
      computer,
      botId: lease.botId,
      runId: lease.runId,
      lease,
    });
  }
  await Promise.all(
    teardownTargets.map(async ({ computer, botId, runId, lease }) => {
      if (!computer.providerRef) return;
      const context = {
        operationId: "stop",
        traceId: "stop",
        spaceId: actor.spaceId,
        userId: actor.userId,
        botId,
        runId,
        screenLeaseId: screenLeaseIdForRun(lease, runId),
        cancelRunWork: true,
        signal: new AbortController().signal,
      };
      const ref = toComputerRef(computer);
      await cancelComputerRunWork(deps.sandbox, ref, computer.id, runId, context);
      await deps.sandbox.releaseScreen?.(ref, context).catch(() => undefined);
    }),
  );
  await expireComputerExecutionLeases(deps.prisma, { runId: { in: runIds } });
  await Promise.all(continuationRunIds.map((runId) => wakeRun(deps.jobs, runId)));
  await Promise.all(handedOnRuns.map((run) => startNextRunWaitingOnChat(deps, run)));
}
