import { createHash } from "node:crypto";
import type {
  BackgroundJob,
  JobPublisher,
  MeetingCalendarEvent,
  MeetingCalendarProvider,
} from "@rakazo/adapter-kit";
import { RetryJobLaterError } from "@rakazo/adapter-kit";
import { ClientError, deadlineSignal } from "@rakazo/core";
import type { HeldLease, Prisma, PrismaClient } from "@rakazo/db";
import { assertLeaseHeld } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { parseMeetingUrl } from "../meeting-link.js";

import { signCalendarConnectionRef } from "./calendar-authorization.js";

const OCCURRENCE_RULE_RETENTION_MS = 7 * 24 * 60 * 60_000;
export const CONNECT_RECOVERY_MS = 10 * 60_000;
const CONNECT_RETRY_MS = 30_000;
const CALENDAR_REFRESH_MS = 6 * 60 * 60_000;

export type CalendarRule = { scope: string; targetId: string; botId: string | null };

export function matchCalendarRule<T extends CalendarRule>(
  rules: readonly T[],
  event: Pick<MeetingCalendarEvent, "id" | "seriesId">,
) {
  return (
    rules.find((rule) => rule.scope === "event" && rule.targetId === event.id) ??
    rules.find((rule) => rule.scope === "series" && rule.targetId === event.seriesId)
  );
}

export function meetingBookingKey(
  spaceId: string,
  botId: string,
  meetingKey: string,
  startsAt: Date,
) {
  const digest = createHash("sha256")
    .update(JSON.stringify([spaceId, botId, meetingKey, startsAt.toISOString()]))
    .digest("hex");
  return `calendar:${digest}`;
}

export async function selectedCalendarRule(
  db: Pick<Prisma.TransactionClient, "meetingCalendarRule">,
  connectionId: string,
  event: MeetingCalendarEvent,
) {
  const rules = await db.meetingCalendarRule.findMany({
    where: {
      connectionId,
      OR: [
        { scope: "event", targetId: event.id },
        ...(event.seriesId ? [{ scope: "series", targetId: event.seriesId }] : []),
      ],
    },
    select: { scope: true, targetId: true, botId: true, shareTranscript: true, safety: true },
  });
  return matchCalendarRule(rules, event);
}

export async function syncScheduledTranscriptSharing(
  tx: Pick<Prisma.TransactionClient, "meetingSession">,
  owner: { userId: string; spaceId: string },
  id: string,
  shareTranscript: boolean,
) {
  // The session owner's choice governs the recording. Other bookings keep their own choice for a transfer.
  await tx.meetingSession.updateMany({
    where: {
      id,
      userId: owner.userId,
      spaceId: owner.spaceId,
      status: "scheduled",
      receivedAt: null,
      shareTranscript: !shareTranscript,
    },
    data: { shareTranscript },
  });
}

export async function pruneOccurrenceRules(
  deps: { prisma: PrismaClient; provider: MeetingCalendarProvider; now: Date },
  connectionId: string,
  calendarId: string,
  rules: { scope: string; targetId: string; eventStartsAt: Date | null }[],
  lease: HeldLease,
) {
  const { prisma, provider, now } = deps;
  const cutoff = new Date(now.getTime() - OCCURRENCE_RULE_RETENTION_MS);
  const stale = rules
    .filter(
      ({ scope, eventStartsAt }) => scope === "event" && (!eventStartsAt || eventStartsAt < cutoff),
    )
    .slice(0, 10);
  for (const { scope, targetId, eventStartsAt } of stale) {
    lease.signal.throwIfAborted();
    const event = await bestEffort(
      "check an old meeting calendar occurrence",
      provider.getEvent(targetId, deadlineSignal(5_000, lease.signal)),
    );
    if (event === undefined) continue;
    const where = { connectionId, scope, targetId, eventStartsAt };
    await prisma.$transaction(async (tx) => {
      await assertLeaseHeld(tx, lease);
      if (
        event &&
        event.calendarId === calendarId &&
        !event.cancelled &&
        event.startsAt >= cutoff
      ) {
        await tx.meetingCalendarRule.updateMany({
          where,
          data: { eventStartsAt: event.startsAt },
        });
      } else {
        await tx.meetingCalendarRule.deleteMany({ where });
      }
    });
  }
}

export async function reconcileBookingOwner(
  tx: Prisma.TransactionClient,
  sessionId: string,
  now: Date,
) {
  await tx.$queryRaw`SELECT id FROM meeting_sessions WHERE id = ${sessionId} FOR UPDATE`;
  const session = await tx.meetingSession.findFirst({
    where: { id: sessionId, status: "scheduled", receivedAt: null },
    select: { userId: true, spaceId: true },
  });
  if (!session) return;
  const remaining = await tx.meetingCalendarBooking.findMany({
    where: { sessionId },
    orderBy: [{ connectionId: "asc" }, { eventId: "asc" }],
    select: {
      linked: true,
      shareTranscript: true,
      connection: { select: { userId: true, spaceId: true, disconnecting: true } },
    },
  });
  if (!remaining.length) {
    await tx.meetingSession.update({
      where: { id: sessionId },
      data: { status: "ended", activeKey: null, closedAt: now },
    });
    return;
  }

  // Transfer only before any provider observation or captured content, and only
  // to an active member who already booked this same provider bot.
  const bookers = remaining
    .filter(
      ({ linked, connection }) =>
        linked && !connection.disconnecting && connection.spaceId === session.spaceId,
    )
    .map(({ connection, shareTranscript }) => ({ userId: connection.userId, shareTranscript }));
  if (bookers.some(({ userId }) => userId === session.userId)) return;
  const members = await tx.spaceMember.findMany({
    where: {
      spaceId: session.spaceId,
      userId: { in: bookers.map(({ userId }) => userId) },
      member: { user: { deactivatedAt: null } },
    },
    select: { userId: true },
  });
  const active = new Set(members.map(({ userId }) => userId));
  const owner = bookers.find(({ userId }) => active.has(userId));
  if (owner) {
    await tx.meetingSession.update({ where: { id: sessionId }, data: owner });
  }
}

export async function recoverCalendarConnection(
  deps: {
    prisma: PrismaClient;
    provider: MeetingCalendarProvider;
    oauthStateKey: string;
    publish: (owner: { spaceId: string; userId: string }) => Promise<void>;
    now: Date;
  },
  connection: { id: string; spaceId: string; userId: string; createdAt: Date },
  lease: HeldLease,
) {
  const { provider, prisma, oauthStateKey, publish, now } = deps;
  const remote = await provider.findConnection(
    signCalendarConnectionRef(oauthStateKey, connection.id),
    new Date(connection.createdAt.getTime() - CONNECT_RETRY_MS),
    lease.signal,
  );
  if (remote) {
    await prisma.$transaction(async (tx) => {
      await assertLeaseHeld(tx, lease);
      await tx.meetingCalendarConnection.update({
        where: { id: connection.id },
        data: { externalCalendarId: remote.calendarId },
      });
    });
    return remote;
  }
  if (now.getTime() - connection.createdAt.getTime() < CONNECT_RECOVERY_MS) {
    throw new RetryJobLaterError(CONNECT_RETRY_MS);
  }
  await prisma.$transaction(async (tx) => {
    await assertLeaseHeld(tx, lease);
    await tx.meetingCalendarConnection.deleteMany({
      where: { id: connection.id, externalCalendarId: null },
    });
  });
  await publish(connection);
  return null;
}

export async function scheduleCalendarRefresh(
  jobs: JobPublisher,
  backup: BackgroundJob,
  connectionId: string,
  now: Date,
) {
  const phase =
    createHash("sha256").update(connectionId).digest().readUInt32BE() % CALENDAR_REFRESH_MS;
  const after = now.getTime() + 60_000;
  const time = Math.ceil((after - phase) / CALENDAR_REFRESH_MS) * CALENDAR_REFRESH_MS + phase;
  await jobs.enqueue({
    ...backup,
    availableAt: new Date(time),
    replaceKey: `meeting-calendar:refresh:${connectionId}:${time}`,
    keepExisting: true,
  });
}

export function eligibleCalendarLink(
  event: MeetingCalendarEvent,
  window: { upcoming: Date; startsThrough: Date },
) {
  if (
    event.cancelled ||
    event.declined ||
    event.startsAt <= window.upcoming ||
    event.startsAt > window.startsThrough ||
    event.endsAt <= event.startsAt ||
    !event.meetingUrl
  )
    return null;
  try {
    return parseMeetingUrl(event.meetingUrl);
  } catch (error) {
    if (error instanceof ClientError) return null;
    throw error;
  }
}
