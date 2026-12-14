import type { MeetingProvider } from "@rakazo/adapter-kit";
import type {
  Actor,
  MeetingSafetyConfig,
  MeetingSafetyInput,
  MeetingSessionSafety,
} from "@rakazo/contracts";
import {
  canLeaveMeeting,
  MeetingSafetyConfigSchema,
  MeetingSessionSafetySchema,
  MeetingStatusSchema,
} from "@rakazo/contracts";
import type { MeetingSafetyAction, MeetingTrustCalendarContext } from "@rakazo/core";
import {
  applyMeetingSafetyAction,
  deadlineSignal,
  normalizeMeetingSafety,
  parseMeetingSafety,
  resolveMeetingSafety,
  untrustedMeetingError,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";

/** Reads a bot's persisted meeting safety defaults, falling back to DEFAULT_MEETING_SAFETY. */
export function readBotMeetingSafety(botId: string, raw: unknown): MeetingSafetyConfig {
  if (raw == null) return normalizeMeetingSafety(null);
  return normalizeMeetingSafety(
    readJsonColumn<Partial<MeetingSafetyConfig> | null>(
      MeetingSafetyConfigSchema.partial(),
      raw,
      { table: "bots", column: "meetingSafety", id: botId },
      { fallback: null },
    ),
  );
}

/** Reads the enforced safety snapshot stored on a meeting session, or undefined for legacy rows. */
export function readMeetingSessionSafety(
  sessionId: string,
  raw: unknown,
): MeetingSessionSafety | undefined {
  if (raw == null) return undefined;
  return (
    readJsonColumn<MeetingSessionSafety | null>(
      MeetingSessionSafetySchema,
      raw,
      { table: "meeting_sessions", column: "safety", id: sessionId },
      { fallback: null },
    ) ?? undefined
  );
}

/** Reads an optional per-rule safety override stored on a calendar selection rule. */
export function readMeetingRuleSafety(
  ruleKey: string,
  raw: unknown,
): Partial<MeetingSafetyConfig> | undefined {
  if (raw == null) return undefined;
  return (
    readJsonColumn<Partial<MeetingSafetyConfig> | null>(
      MeetingSafetyConfigSchema.partial(),
      raw,
      { table: "meeting_calendar_rules", column: "safety", id: ruleKey },
      { fallback: null },
    ) ?? undefined
  );
}

export async function loadOrganizationAllowedDomains(
  prisma: PrismaClient,
  spaceId: string,
): Promise<string[]> {
  const space = await prisma.space.findUnique({
    where: { id: spaceId },
    select: { organization: { select: { allowedDomains: true } } },
  });
  return space?.organization.allowedDomains ?? [];
}

export async function resolveMeetingJoinSafety(input: {
  prisma: PrismaClient;
  actor: Actor;
  bot: { id: string; meetingSafety: unknown };
  meeting: { url: string; key: string };
  safetyOverride?: Partial<MeetingSafetyInput>;
  source: "user" | "routine";
  resolveCalendarEvent?: (
    actor: Pick<Actor, "spaceId" | "userId">,
    meetingKey: string,
  ) => Promise<MeetingTrustCalendarContext | null>;
}): Promise<MeetingSessionSafety> {
  const baseSafety = readBotMeetingSafety(input.bot.id, input.bot.meetingSafety);
  const safetyConfig = input.safetyOverride
    ? parseMeetingSafety(input.safetyOverride, baseSafety)
    : baseSafety;
  const [organizationAllowedDomains, calendarEvent] = safetyConfig.trustedMeetingCheck
    ? await Promise.all([
        loadOrganizationAllowedDomains(input.prisma, input.actor.spaceId),
        input.resolveCalendarEvent
          ? bestEffort(
              "verify meeting link against connected calendar",
              input.resolveCalendarEvent(
                { spaceId: input.actor.spaceId, userId: input.actor.userId },
                input.meeting.key,
              ),
            ).then((value) => value ?? null)
          : Promise.resolve(null),
      ])
    : [[], null];
  const resolved = resolveMeetingSafety(
    safetyConfig,
    {
      meetingUrl: input.meeting.url,
      actorEmail: input.actor.email,
      trustedDomains: safetyConfig.trustedDomains,
      organizationAllowedDomains,
      calendarEvent,
    },
    { source: input.source },
  );
  if (!resolved.allowJoin) {
    throw untrustedMeetingError(resolved.session.trustReason);
  }
  return resolved.session;
}

export async function persistSessionSafetyAction(input: {
  prisma: PrismaClient;
  actor: Actor;
  row: {
    id: string;
    status: string;
    safety: unknown;
    externalId: string | null;
    provider: string;
  };
  provider?: MeetingProvider;
  providerId?: string;
  action: MeetingSafetyAction;
  notify: (spaceId: string) => Promise<void>;
  onSessionSafetyUpdated?: (
    owner: Pick<Actor, "spaceId" | "userId">,
    sessionId: string,
    safety: MeetingSessionSafety,
  ) => Promise<void>;
}): Promise<{ safety: MeetingSessionSafety; requiresRejoin: boolean }> {
  const status = MeetingStatusSchema.parse(input.row.status);
  const current = readMeetingSessionSafety(input.row.id, input.row.safety);
  const outcome = applyMeetingSafetyAction(status, current, input.action);

  await input.prisma.meetingSession.update({
    where: { id: input.row.id },
    data: { safety: outcome.safety },
  });
  if (
    input.action === "turnOffCamera" &&
    input.row.externalId &&
    input.row.provider === input.providerId &&
    canLeaveMeeting(status) &&
    input.provider?.disableCamera
  ) {
    await bestEffort(
      "disable live meeting camera",
      input.provider.disableCamera(input.row.externalId, deadlineSignal(10_000)),
    );
  }
  await input.notify(input.actor.spaceId);
  if (status === "scheduled" && input.onSessionSafetyUpdated) {
    await bestEffort(
      "sync scheduled meeting after safety update",
      input.onSessionSafetyUpdated(
        { spaceId: input.actor.spaceId, userId: input.actor.userId },
        input.row.id,
        outcome.safety,
      ),
    );
  }
  return outcome;
}
