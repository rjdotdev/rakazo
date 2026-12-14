import { createHash, timingSafeEqual } from "node:crypto";
import type { MeetingCalendarEvent } from "@rakazo/adapter-kit";
import type { MeetingSessionSafety } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { parseMeetingUrl } from "../meeting-link.js";
import { readMeetingSessionSafety } from "../meeting-media-grant.js";
import { signCalendarConnectionRef } from "./calendar-authorization.js";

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

export async function loadCalendarTrustContext(
  prisma: PrismaClient,
  owner: { spaceId: string; userId: string },
) {
  const [space, user] = await Promise.all([
    prisma.space.findUnique({
      where: { id: owner.spaceId },
      select: { organization: { select: { allowedDomains: true } } },
    }),
    prisma.user.findUnique({ where: { id: owner.userId }, select: { email: true } }),
  ]);
  return {
    organizationAllowedDomains: space?.organization.allowedDomains ?? [],
    actorEmail: user?.email ?? null,
  };
}

export async function loadBookingSafety(
  prisma: PrismaClient,
  bookings: readonly { eventId: string; sessionId: string }[],
): Promise<Map<string, { sessionId: string; safety?: MeetingSessionSafety }>> {
  const result = new Map<string, { sessionId: string; safety?: MeetingSessionSafety }>();
  if (!bookings.length) return result;
  const rows = await prisma.meetingSession.findMany({
    where: { id: { in: bookings.map(({ sessionId }) => sessionId) } },
    select: { id: true, safety: true },
  });
  const byId = new Map(rows.map((row) => [row.id, readMeetingSessionSafety(row.id, row.safety)]));
  for (const booking of bookings) {
    result.set(booking.eventId, {
      sessionId: booking.sessionId,
      safety: byId.get(booking.sessionId),
    });
  }
  return result;
}

export function eligibleCalendarLink(
  event: MeetingCalendarEvent,
  { upcoming, startsThrough }: { upcoming: Date; startsThrough: Date },
) {
  if (
    event.cancelled ||
    event.declined ||
    event.startsAt <= upcoming ||
    event.startsAt > startsThrough ||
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

export function matchCalendarConnectionRef(oauthStateKey: string, ref?: string) {
  const id = ref?.split(".", 1)[0];
  if (!id || !ref || !/^[0-9a-f-]{36}$/u.test(id)) return null;
  const expected = Buffer.from(signCalendarConnectionRef(oauthStateKey, id));
  const received = Buffer.from(ref);
  return expected.length === received.length && timingSafeEqual(expected, received) ? id : null;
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
    select: { scope: true, targetId: true, botId: true, shareTranscript: true },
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
