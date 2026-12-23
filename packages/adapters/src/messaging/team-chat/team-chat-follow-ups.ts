import { randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { teamChatFollowUpJob, teamChatFollowUpJobKey } from "@rakazo/adapter-kit";
import { teamChatFollowUpPrompt } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { runAsSystem, TEAM_CHAT_FOLLOW_UP_SENDER_ID } from "@rakazo/db";
import type { TeamChat } from "./team-chat.js";

/** How much of the thread a follow-up's run reads, newest kept. */
const FOLLOW_UP_THREAD_MESSAGES = 20;
/** A follow-up that a person's reply still stops. */
const OPEN_STATUSES = ["scheduled", "running"];

type FollowUpThread = { externalConversationId: string; replyThreadId: string };

/**
 * Serializes scheduling and stepping aside in one thread, so a reply either stops a follow-up or
 * is seen by the run scheduling it.
 */
async function lockFollowUp(tx: Prisma.TransactionClient, thread: FollowUpThread): Promise<void> {
  const key = `team_chat.follow_up:${thread.externalConversationId}:${thread.replyThreadId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

/** Whether a person wrote in the thread after `since`, other than in the messages of `except`. */
async function personWroteSince(
  tx: Pick<Prisma.TransactionClient, "externalMessage">,
  thread: FollowUpThread,
  since: Date,
  except: string[] = [],
): Promise<boolean> {
  const reply = await tx.externalMessage.findFirst({
    where: {
      ...thread,
      senderIsBot: false,
      createdAt: { gt: since },
      id: { notIn: except },
    },
    select: { id: true },
  });
  return reply !== null;
}

/**
 * Stops the thread's follow-up, as part of `tx`: one still waiting, and one whose run is writing,
 * since a reply is only recorded for a message still running.
 */
export async function stopFollowUpIn(
  tx: Prisma.TransactionClient,
  jobs: Pick<JobPublisher, "cancelIn">,
  thread: FollowUpThread,
): Promise<void> {
  await lockFollowUp(tx, thread);
  const open = await tx.externalMessage.findMany({
    where: {
      ...thread,
      senderId: TEAM_CHAT_FOLLOW_UP_SENDER_ID,
      status: { in: OPEN_STATUSES },
    },
    select: { id: true },
  });
  if (open.length === 0) return;
  await tx.externalMessage.updateMany({
    where: {
      id: { in: open.map(({ id }) => id) },
      status: { in: OPEN_STATUSES },
    },
    data: { status: "cancelled" },
  });
  for (const { id } of open) await jobs.cancelIn(tx, teamChatFollowUpJobKey(id));
}

/**
 * Schedules the thread's one follow-up, replacing any earlier one. False when a person wrote after
 * the messages the scheduling run answers: they already broke the silence.
 */
export async function scheduleFollowUp(
  deps: { prisma: PrismaClient; jobs: Pick<JobPublisher, "enqueueIn" | "cancelIn"> },
  thread: FollowUpThread,
  input: {
    question: string;
    dueAt: Date;
    answering: { since: Date; messageIds: string[] };
    /** Records the call's result with the follow-up, so a repeated call never makes a second one. */
    settle: (tx: Prisma.TransactionClient) => Promise<boolean>;
  },
): Promise<boolean> {
  return deps.prisma.$transaction(async (tx) => {
    await lockFollowUp(tx, thread);
    if (await personWroteSince(tx, thread, input.answering.since, input.answering.messageIds))
      return false;
    await stopFollowUpIn(tx, deps.jobs, thread);
    const followUp = await tx.externalMessage.create({
      data: {
        ...thread,
        providerEventId: `follow-up:${randomUUID()}`,
        // Overheard rather than addressed to the bot, so its run may stay silent.
        kind: "ambient",
        senderId: TEAM_CHAT_FOLLOW_UP_SENDER_ID,
        senderName: "Follow-up",
        senderIsBot: true,
        content: input.question,
        status: "scheduled",
      },
      select: { id: true },
    });
    await deps.jobs.enqueueIn(tx, teamChatFollowUpJob(followUp.id, input.dueAt));
    if (!(await input.settle(tx))) throw new Error("Follow-up call was already settled");
    return true;
  });
}

/**
 * A follow-up is due: its run starts like any message's, claiming it in the run's own transaction,
 * so a reply that stopped it first wins.
 */
export async function fireFollowUp(
  { prisma }: { prisma: PrismaClient },
  teamChat: Pick<TeamChat, "startAgentRun" | "available">,
  externalMessageId: string,
): Promise<void> {
  await runAsSystem("follow up in a quiet team-chat thread", async () => {
    const followUp = await prisma.externalMessage.findUnique({
      where: { id: externalMessageId, status: "scheduled" },
      select: {
        externalConversationId: true,
        replyThreadId: true,
        createdAt: true,
        externalConversation: {
          select: { conversationId: true, bot: { select: { archivedAt: true } } },
        },
      },
    });
    if (!followUp?.replyThreadId) return;
    const { externalConversationId, replyThreadId, externalConversation } = followUp;
    if (
      externalConversation.bot.archivedAt ||
      !(await teamChat.available(externalConversation)) ||
      // The previous release records a reply without stopping the follow-up.
      (await personWroteSince(
        prisma,
        { externalConversationId, replyThreadId },
        followUp.createdAt,
      ))
    ) {
      await prisma.externalMessage.updateMany({
        where: { id: externalMessageId, status: "scheduled" },
        data: { status: "cancelled" },
      });
      return;
    }
    await teamChat.startAgentRun(externalMessageId, ["scheduled"]);
  });
}

/** What a follow-up's run reads: what it waits on, and its thread as it stands now. */
export async function followUpPrompt(
  prisma: PrismaClient,
  followUp: {
    id: string;
    content: string;
    externalConversation: { provider: string; displayName: string | null };
  },
  said: (message: {
    id: string;
    content: string;
    voiceTranscripts: Prisma.JsonValue | null;
  }) => string,
): Promise<string> {
  const { externalConversationId, replyThreadId } = await prisma.externalMessage.findUniqueOrThrow({
    where: { id: followUp.id },
    select: { externalConversationId: true, replyThreadId: true },
  });
  const thread = await prisma.externalMessage.findMany({
    where: {
      externalConversationId,
      replyThreadId,
      senderId: { not: TEAM_CHAT_FOLLOW_UP_SENDER_ID },
    },
    orderBy: { createdAt: "desc" },
    take: FOLLOW_UP_THREAD_MESSAGES,
    select: { id: true, senderName: true, content: true, voiceTranscripts: true },
  });
  return teamChatFollowUpPrompt({
    provider: followUp.externalConversation.provider,
    channelName: followUp.externalConversation.displayName,
    question: followUp.content,
    messages: thread
      .reverse()
      .map((message) => ({ senderName: message.senderName, content: said(message) })),
  });
}
