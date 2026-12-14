import type { MeetingCalendarEvent, MeetingCalendarProvider } from "@rakazo/adapter-kit";
import type {
  Actor,
  MeetingSafetyConfig,
  MeetingSafetyInput,
  MeetingSessionSafety,
} from "@rakazo/contracts";
import type { MeetingTrustCalendarContext } from "@rakazo/core";
import {
  ClientError,
  deadlineSignal,
  normalizeMeetingSafety,
  parseMeetingSafety,
  resolveMeetingSafety,
  untrustedMeetingError,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { parseMeetingUrl } from "../meeting-link.js";
import {
  loadOrganizationAllowedDomains,
  readBotMeetingSafety,
  readMeetingRuleSafety,
  readMeetingSessionSafety,
} from "../meeting-safety.js";

type Owner = Pick<Actor, "spaceId" | "userId">;

interface CalendarSafetyScope {
  organizationAllowedDomains: string[];
  actorEmail: string | null;
}

export async function loadCalendarSafetyScope(
  prisma: PrismaClient,
  owner: Owner,
): Promise<CalendarSafetyScope> {
  const [organizationAllowedDomains, userRecord] = await Promise.all([
    loadOrganizationAllowedDomains(prisma, owner.spaceId),
    prisma.user.findUnique({ where: { id: owner.userId }, select: { email: true } }),
  ]);
  return { organizationAllowedDomains, actorEmail: userRecord?.email ?? null };
}

export function resolveCalendarEventSafety(input: {
  botId: string;
  botSafetyRaw: unknown;
  ruleKey?: string;
  ruleSafetyRaw?: unknown;
  meetingUrl: string;
  event: MeetingCalendarEvent;
  scope: CalendarSafetyScope;
}) {
  const botSafety = readBotMeetingSafety(input.botId, input.botSafetyRaw);
  const ruleSafety = input.ruleKey
    ? readMeetingRuleSafety(input.ruleKey, input.ruleSafetyRaw)
    : undefined;
  const config = ruleSafety ? normalizeMeetingSafety(ruleSafety, botSafety) : botSafety;
  return {
    config,
    resolved: resolveMeetingSafety(config, {
      meetingUrl: input.meetingUrl,
      actorEmail: input.scope.actorEmail,
      trustedDomains: config.trustedDomains,
      organizationAllowedDomains: input.scope.organizationAllowedDomains,
      calendarEvent: input.event,
    }),
  };
}

export async function validateCalendarSelectionSafety(input: {
  prisma: PrismaClient;
  actor: Owner;
  botId: string;
  action: "once" | "series";
  meetingUrl: string;
  event: MeetingCalendarEvent;
  safetyOverride?: Partial<MeetingSafetyInput>;
}): Promise<MeetingSafetyConfig | undefined> {
  const [botRecord, scope] = await Promise.all([
    input.prisma.bot.findFirst({
      where: { id: input.botId, spaceId: input.actor.spaceId, archivedAt: null },
      select: { id: true, meetingSafety: true },
    }),
    loadCalendarSafetyScope(input.prisma, input.actor),
  ]);
  const baseSafety = botRecord
    ? readBotMeetingSafety(botRecord.id, botRecord.meetingSafety)
    : normalizeMeetingSafety(null);
  const effectiveConfig = input.safetyOverride
    ? parseMeetingSafety(input.safetyOverride, baseSafety)
    : baseSafety;
  if (input.action === "once" && effectiveConfig.trustedMeetingCheck) {
    const resolved = resolveMeetingSafety(effectiveConfig, {
      meetingUrl: input.meetingUrl,
      actorEmail: scope.actorEmail,
      trustedDomains: effectiveConfig.trustedDomains,
      organizationAllowedDomains: scope.organizationAllowedDomains,
      calendarEvent: input.event,
    });
    if (!resolved.allowJoin) {
      throw untrustedMeetingError(resolved.session.trustReason);
    }
  }
  return input.safetyOverride ? effectiveConfig : undefined;
}

export async function findCalendarEventByMeetingKey(
  provider: MeetingCalendarProvider,
  externalCalendarId: string,
  now: Date,
  meetingKey: string,
): Promise<MeetingTrustCalendarContext | null> {
  const filter = {
    upcoming: new Date(now.getTime() - 2 * 60 * 60_000),
    startsThrough: new Date(now.getTime() + 24 * 60 * 60_000),
  };
  for await (const event of provider.listEvents(
    externalCalendarId,
    filter,
    deadlineSignal(5_000),
  )) {
    if (event.cancelled || event.declined || !event.meetingUrl) continue;
    let parsed: ReturnType<typeof parseMeetingUrl> | null = null;
    try {
      parsed = parseMeetingUrl(event.meetingUrl);
    } catch (error) {
      if (!(error instanceof ClientError)) throw error;
    }
    if (parsed?.key === meetingKey) {
      return {
        organizerEmail: event.organizerEmail,
        organizerIsSelf: event.organizerIsSelf,
        attendeeEmails: event.attendeeEmails,
      };
    }
  }
  return null;
}

export async function loadBookingSessionSafety(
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

export async function applySessionSafetyToCalendarRules(
  prisma: PrismaClient,
  connectionId: string,
  sessionId: string,
  safety: MeetingSessionSafety,
) {
  const bookings = await prisma.meetingCalendarBooking.findMany({
    where: { connectionId, sessionId },
    select: { eventId: true, startsAt: true, shareTranscript: true },
  });
  if (!bookings.length) return false;
  const session = await prisma.meetingSession.findUnique({
    where: { id: sessionId },
    select: { botId: true },
  });
  if (!session) return false;
  const override: Partial<MeetingSafetyInput> = {
    listenOnly: safety.listenOnly,
    noInteraction: safety.noInteraction,
    cameraOff: safety.cameraOff,
    ...(safety.trustStatus === "trusted" && { trustedMeetingCheck: false }),
  };
  await prisma.$transaction(async (tx) => {
    for (const booking of bookings) {
      await tx.meetingCalendarRule.upsert({
        where: {
          connectionId_scope_targetId: { connectionId, scope: "event", targetId: booking.eventId },
        },
        create: {
          connectionId,
          scope: "event",
          targetId: booking.eventId,
          botId: session.botId,
          shareTranscript: booking.shareTranscript,
          eventStartsAt: booking.startsAt,
          safety: override,
        },
        update: { botId: session.botId, safety: override },
      });
    }
  });
  return true;
}
