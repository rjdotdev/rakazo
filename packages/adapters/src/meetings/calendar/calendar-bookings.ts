import type { MeetingCalendarEvent, MeetingCalendarProvider } from "@rakazo/adapter-kit";
import type { HeldLease, Prisma, PrismaClient } from "@rakazo/db";
import { assertLeaseHeld } from "@rakazo/db";
import { keptMeetingControls } from "../meeting-controls.js";
import type { MeetingService } from "../meeting-service.js";
import { meetingUtcDayStart } from "../meeting-service.js";
import { releaseSessionBooking } from "./calendar-release.js";
import type { CalendarReservation, CalendarRule } from "./calendar-rules.js";
import {
  calendarLink,
  invitedAudience,
  matchCalendarRule,
  meetingBookingKey,
  pendingRemovalDigest,
  selectedCalendarRule,
} from "./calendar-rules.js";
import type { MeetingCalendarOptions } from "./calendar-service.js";

export type Booking = { eventId: string; sessionId: string; startsAt: Date };
export type AdmissionCandidates = {
  events: MeetingCalendarEvent[];
  bookings: Map<string, Booking>;
  rules: CalendarRule[];
};

// Recheck ownership under the admission and calendar locks before replacing a default.
export async function displaceAutomaticBooking(
  db: Prisma.TransactionClient,
  connection: { id: string; spaceId: string; userId: string },
  selected: MeetingCalendarEvent,
  { events, bookings, rules }: AdmissionCandidates,
  now: Date,
) {
  const day = meetingUtcDayStart(selected.startsAt.getTime());
  for (const event of events.toReversed()) {
    const booking = bookings.get(event.id);
    if (
      !booking ||
      booking.startsAt <= now ||
      meetingUtcDayStart(booking.startsAt.getTime()) !== day ||
      matchCalendarRule(rules, event)?.scope !== "calendar"
    )
      continue;
    await db.$queryRaw`SELECT id FROM meeting_sessions WHERE id = ${booking.sessionId} FOR UPDATE`;
    const session = await db.meetingSession.findFirst({
      where: { id: booking.sessionId, status: "scheduled", receivedAt: null, closedAt: null },
      select: { botId: true },
    });
    if (
      !session ||
      (await db.meetingCalendarBooking.count({ where: { sessionId: booking.sessionId } })) !== 1
    )
      continue;
    const current = await selectedCalendarRule(db, connection, event);
    if (current?.scope !== "calendar" || current.botId !== session.botId) continue;
    await db.meetingSession.update({
      where: { id: booking.sessionId },
      data: { shareTranscript: false, activeKey: null },
    });
    await db.meetingCalendarBooking.update({
      where: { connectionId_eventId: { connectionId: connection.id, eventId: booking.eventId } },
      data: { linked: false, shareTranscript: false, configDigest: pendingRemovalDigest },
    });
    return booking;
  }
}

export async function syncScheduledTranscriptSharing(
  tx: Pick<Prisma.TransactionClient, "meetingSession" | "meetingCalendarBooking">,
  id: string,
) {
  // A private occurrence vetoes sharing across all calendars attached to this session.
  const bookings = await tx.meetingCalendarBooking.findMany({
    where: { sessionId: id },
    select: { withdrawn: true, shareTranscript: true, configDigest: true },
  });
  const shareTranscript =
    bookings.some((b) => !b.withdrawn && b.configDigest !== pendingRemovalDigest) &&
    bookings.every((b) => b.shareTranscript);
  await tx.meetingSession.updateMany({
    where: {
      id,
      closedAt: null,
      ...(shareTranscript && { status: "scheduled", receivedAt: null }),
      shareTranscript: !shareTranscript,
    },
    data: { shareTranscript },
  });
}

export function bookingChanged(
  previous: ReturnType<typeof invitedAudience> & {
    configDigest: string;
    shareTranscript: boolean;
    seriesId: string | null;
    withdrawn: boolean;
  },
  { audience, configDigest }: CalendarReservation,
  { shareTranscript }: { shareTranscript: boolean },
  { seriesId }: MeetingCalendarEvent,
) {
  const { internalMeeting, largeMeeting } = audience;
  return (
    previous.internalMeeting !== internalMeeting ||
    previous.largeMeeting !== largeMeeting ||
    previous.configDigest !== configDigest ||
    previous.shareTranscript !== shareTranscript ||
    previous.seriesId !== seriesId ||
    previous.withdrawn
  );
}

export async function dropFinishedBookings(
  db: PrismaClient,
  connectionId: string,
  past: string[],
  lease: HeldLease,
) {
  await db.$transaction(async (tx) => {
    await assertLeaseHeld(tx, lease);
    const unfinished = await tx.meetingSession.findMany({
      where: { id: { in: past }, OR: [{ closedAt: null }, { status: "processing" }] },
      select: { id: true },
    });
    await tx.meetingCalendarBooking.deleteMany({
      where: {
        connectionId,
        sessionId: { in: past, notIn: unfinished.map(({ id }) => id) },
      },
    });
  });
}

export async function priorBookedSession(
  db: PrismaClient,
  id: string,
  { userId }: { userId: string },
) {
  const session = await db.meetingSession.findFirst({
    where: { id },
    select: {
      userId: true,
      speechChoice: true,
      cameraOff: true,
      botId: true,
      activeKey: true,
      closedAt: true,
      status: true,
    },
  });
  return session && { ...session, answer: keptMeetingControls(session, userId).speechChoice };
}

/** Lets the next booking of this event, or of the same call at the same time, find its choices. */
export async function markRemovedBooking(
  db: Prisma.TransactionClient,
  { sessionId, eventId }: Pick<Booking, "sessionId" | "eventId">,
) {
  await db.$executeRaw`
    UPDATE meeting_sessions
    SET "removedBookings" = "removedBookings" || array_remove(ARRAY[${eventId}, "activeKey"], NULL)
    WHERE id = ${sessionId} AND NOT ${eventId} = ANY("removedBookings")
  `;
}

/**
 * Hands the choices kept under these marks to the session that books the meeting now, and returns
 * them for one that is still to be created. Leave to speak stays with its own event, while a mute
 * also follows the call to another one. The marks of other events stay, so each finds its own choice.
 */
export async function takeKeptControls(
  tx: Prisma.TransactionClient,
  { spaceId, userId }: { spaceId: string; userId: string },
  botId: string,
  { eventId, key }: { eventId: string; key: string },
  existing?: { id: string; userId: string; speechChoice: string | null },
) {
  const marks = [eventId, key];
  const kept = await tx.$queryRaw<
    Array<
      Parameters<typeof keptMeetingControls>[0] & {
        id: string;
        removedBookings: string[];
        sameEvent: boolean;
      }
    >
  >`
    WITH found AS (
      SELECT id AS found, ${eventId} = ANY("removedBookings") AS "sameEvent" FROM meeting_sessions
      WHERE "spaceId" = ${spaceId} AND "botId" = ${botId} AND "removedBookings" && ${marks}
      FOR UPDATE
    ), taken AS (
      UPDATE meeting_sessions
      SET "removedBookings" = ARRAY(
        SELECT mark FROM unnest("removedBookings") mark WHERE mark <> ALL(${marks})
      )
      FROM found WHERE id = found
      RETURNING id, "userId", "speechChoice", "cameraOff", "removedBookings", "createdAt", "sameEvent"
    )
    SELECT * FROM taken
    ORDER BY ("sameEvent" OR "speechChoice" = 'muted') IS TRUE DESC, "createdAt" DESC LIMIT 1
  `;
  const session = kept[0];
  if (!session || session.id === existing?.id) return;
  // The new session remembers where its choices came from, so they are not applied again later.
  const earlier = await tx.meetingSession.findMany({
    where: { id: { in: session.removedBookings } },
    select: { id: true },
  });
  const removedBookings = [...earlier.map(({ id }) => id), session.id];
  const controls = keptMeetingControls(session, existing?.userId ?? userId);
  if (!session.sameEvent && controls.speechChoice !== "muted") controls.speechChoice = null;
  if (!existing) return { ...controls, removedBookings };
  // Someone else booked the moved meeting first. A mute reaches it once, and other choices made
  // there stand.
  const speechChoice =
    controls.speechChoice === "muted" ? "muted" : (existing.speechChoice ?? controls.speechChoice);
  await tx.meetingSession.updateMany({
    where: { id: existing.id, NOT: { removedBookings: { has: session.id } } },
    data: { speechChoice, cameraOff: controls.cameraOff || undefined },
  });
  await tx.meetingSession.update({
    where: { id: existing.id },
    data: { removedBookings: { push: removedBookings } },
  });
}

export async function reconcileBookingOwner(
  tx: Prisma.TransactionClient,
  sessionId: string,
  now: Date,
) {
  await tx.$queryRaw`SELECT id FROM meeting_sessions WHERE id = ${sessionId} FOR UPDATE`;
  const session = await tx.meetingSession.findFirst({
    where: { id: sessionId, status: "scheduled", receivedAt: null },
    select: { userId: true, spaceId: true, speechChoice: true, cameraOff: true },
  });
  if (!session) return syncScheduledTranscriptSharing(tx, sessionId);
  const remaining = await tx.meetingCalendarBooking.findMany({
    where: { sessionId },
    orderBy: [{ connectionId: "asc" }, { eventId: "asc" }],
    select: {
      linked: true,
      configDigest: true,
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
    .map(({ connection }) => ({ userId: connection.userId }));
  // An owner whose booking is being sent again keeps the meeting and its choices.
  const owns = remaining.some(
    ({ configDigest, connection }) =>
      configDigest !== pendingRemovalDigest &&
      !connection.disconnecting &&
      connection.userId === session.userId,
  );
  if (owns) return syncScheduledTranscriptSharing(tx, sessionId);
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
    await tx.meetingSession.update({
      where: { id: sessionId },
      data: { ...owner, ...keptMeetingControls(session, owner.userId) },
    });
    await syncScheduledTranscriptSharing(tx, sessionId);
  }
}

export async function reconcileStartedBooking(
  db: PrismaClient,
  provider: MeetingCalendarProvider,
  connection: { id: string; spaceId: string; userId: string },
  calendarId: string,
  booking: Booking & { internalMeeting: boolean; largeMeeting: boolean },
  members: ReadonlySet<string>,
  lease: HeldLease,
  meetings?: Pick<MeetingService, "notify">,
) {
  const session = await db.meetingSession.findFirst({
    where: { id: booking.sessionId, OR: [{ closedAt: null }, { status: "processing" }] },
    select: { botId: true, status: true, activeKey: true },
  });
  if (!session) return false;
  const pending = ["scheduled", "joining", "waiting"].includes(session.status);
  const where = {
    connectionId: connection.id,
    eventId: booking.eventId,
    sessionId: booking.sessionId,
  };
  const checkSelection =
    pending ||
    Boolean(
      await db.meetingCalendarBooking.findFirst({
        where: { ...where, withdrawn: true },
        select: { eventId: true },
      }),
    );
  if (!checkSelection && session.status !== "joined") return false;

  const event = await provider.getEvent(booking.eventId, lease.signal);
  const link =
    event &&
    event.calendarId === calendarId &&
    !event.cancelled &&
    !event.declined &&
    calendarLink(event);
  const sameCall =
    event &&
    link &&
    session.activeKey ===
      meetingBookingKey(connection.spaceId, session.botId, link.key, event.startsAt);
  const audience = invitedAudience(sameCall ? event.participantEmails : undefined, members);
  if (
    booking.internalMeeting !== audience.internalMeeting ||
    booking.largeMeeting !== audience.largeMeeting
  ) {
    await db.$transaction(async (tx) => {
      await assertLeaseHeld(tx, lease);
      await tx.meetingCalendarBooking.updateMany({ where, data: audience });
    });
    await meetings?.notify(connection.spaceId);
  }
  // A live call keeps taking notes even if its invitation changes.
  if (!checkSelection) return false;
  if (!event || !link || (pending && !sameCall)) return true;
  const rule = await selectedCalendarRule(db, connection, event);
  return !rule?.botId || rule.botId !== session.botId;
}

export async function removeCalendarBooking(
  { provider, prisma, meetings, now = () => new Date() }: MeetingCalendarOptions,
  connectionId: string,
  booking: Booking,
  lease: HeldLease,
) {
  // Marked first, so the next booking finds the owner's choices even if this removal fails.
  await markRemovedBooking(prisma, booking);
  if (provider.schedulesPerSession) {
    await releaseSessionBooking(prisma, provider, connectionId, booking, lease, async () => {
      await prisma.$transaction(async (tx) => {
        await assertLeaseHeld(tx, lease);
        await tx.meetingCalendarBooking.deleteMany({
          where: { connectionId, eventId: booking.eventId, sessionId: booking.sessionId },
        });
        await reconcileBookingOwner(tx, booking.sessionId, now());
      });
    });
    return null;
  }
  const failure = await provider.unschedule(booking.eventId, lease.signal).then(
    () => null,
    (error: unknown) => ({ error }),
  );
  const leave = await prisma.$transaction(async (tx) => {
    await assertLeaseHeld(tx, lease);
    const { sessionId, eventId } = booking;
    await tx.$queryRaw`SELECT id FROM meeting_sessions WHERE id = ${sessionId} FOR UPDATE`;
    const where = { connectionId, eventId, sessionId };
    if (failure)
      await tx.meetingCalendarBooking.updateMany({
        where,
        data: { linked: false, configDigest: pendingRemovalDigest },
      });
    else await tx.meetingCalendarBooking.deleteMany({ where });

    // A retry marker is not a request to keep the bot in the call.
    const remaining = await tx.meetingCalendarBooking.findMany({
      where: { sessionId },
      select: { configDigest: true },
    });
    if (
      meetings &&
      (remaining.length || booking.startsAt <= now()) &&
      remaining.every((row) => row.configDigest === pendingRemovalDigest)
    ) {
      await tx.meetingSession.updateMany({
        where: { id: sessionId, status: { not: "ready" } },
        data: { shareTranscript: false },
      });
      return meetings.prepareLeave(tx, sessionId);
    }
    await reconcileBookingOwner(tx, sessionId, now());
  });
  await leave?.();
  return failure;
}

export async function lockConnectedCalendar(tx: Prisma.TransactionClient, connectionId: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM meeting_calendar_connections
    WHERE id = ${connectionId} AND NOT disconnecting
    FOR UPDATE
  `;
  return Boolean(row);
}
