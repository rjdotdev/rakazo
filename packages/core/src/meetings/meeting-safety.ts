import type {
  MeetingSafetyConfig,
  MeetingSafetyInput,
  MeetingSessionSafety,
  MeetingStatus,
  MeetingTrustReason,
  MeetingTrustStatus,
} from "@rakazo/contracts";
import { canLeaveMeeting, hasLeftMeeting } from "@rakazo/contracts";
import {
  emailMatchesAllowedDomains,
  MAX_ORGANIZATION_ALLOWED_DOMAINS,
  normalizeAllowedDomain,
} from "../account/organization-domains.js";
import { ClientError } from "../primitives/client-error.js";

/** Calls with at least this many attendees are treated as large and join listen-only until trusted. */
export const LARGE_MEETING_ATTENDEE_THRESHOLD = 10;

export const DEFAULT_MEETING_SAFETY: MeetingSafetyConfig = {
  listenOnly: false,
  trustedMeetingCheck: true,
  untrustedPolicy: "downgrade",
  trustedDomains: [],
  noInteraction: false,
  cameraOff: false,
};

export type MeetingSafetyAction =
  | "disableInteractivity"
  | "enableInteractivity"
  | "turnOffCamera"
  | "confirmTrust";

export interface MeetingTrustCalendarContext {
  organizerEmail?: string | null;
  organizerIsSelf?: boolean;
  attendeeEmails?: readonly string[];
  attendeeCount?: number;
}

interface MeetingTrustContext {
  meetingUrl: string;
  actorEmail?: string | null;
  trustedDomains: readonly string[];
  organizationAllowedDomains?: readonly string[];
  calendarEvent?: MeetingTrustCalendarContext | null;
}

interface MeetingTrustVerdict {
  trusted: boolean;
  status: MeetingTrustStatus;
  reason: MeetingTrustReason;
}

const SHARED_MEETING_HOSTS = new Set([
  "meet.google.com",
  "zoom.us",
  "www.zoom.us",
  "teams.microsoft.com",
  "teams.cloud.microsoft",
]);

const SHARED_ZOOM_CLUSTER = /^us\d+web\.zoom\.us$/;

function normalizeDomainList(domains?: readonly string[] | null, strict = false): string[] {
  if (!domains?.length) return [];
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of domains) {
    const domain = normalizeAllowedDomain(raw);
    if (!domain) {
      if (strict) {
        throw new ClientError("BAD_REQUEST", "Enter a valid domain such as example.com.");
      }
      continue;
    }
    if (seen.has(domain)) continue;
    seen.add(domain);
    normalized.push(domain);
    if (!strict && normalized.length >= MAX_ORGANIZATION_ALLOWED_DOMAINS) break;
  }
  if (strict && normalized.length > MAX_ORGANIZATION_ALLOWED_DOMAINS) {
    throw new ClientError(
      "BAD_REQUEST",
      `You can list at most ${MAX_ORGANIZATION_ALLOWED_DOMAINS} trusted domains.`,
    );
  }
  return normalized;
}

function mergeMeetingSafety(
  input: Partial<MeetingSafetyInput> | null | undefined,
  base: MeetingSafetyConfig,
  strict: boolean,
): MeetingSafetyConfig {
  if (!input) return { ...base, trustedDomains: [...base.trustedDomains] };
  return {
    listenOnly: input.listenOnly ?? base.listenOnly,
    trustedMeetingCheck: input.trustedMeetingCheck ?? base.trustedMeetingCheck,
    untrustedPolicy: input.untrustedPolicy ?? base.untrustedPolicy,
    trustedDomains:
      input.trustedDomains !== undefined
        ? normalizeDomainList(input.trustedDomains, strict)
        : [...base.trustedDomains],
    noInteraction: input.noInteraction ?? base.noInteraction,
    cameraOff: input.cameraOff ?? base.cameraOff,
  };
}

/** Lenient normalizer for persisted or partial meeting safety config. */
export function normalizeMeetingSafety(
  input?: Partial<MeetingSafetyInput> | null,
  base: MeetingSafetyConfig = DEFAULT_MEETING_SAFETY,
): MeetingSafetyConfig {
  return mergeMeetingSafety(input, base, false);
}

/** Strict parser for user-submitted safety updates; rejects invalid domains with ClientError. */
export function parseMeetingSafety(
  input: Partial<MeetingSafetyInput>,
  base: MeetingSafetyConfig = DEFAULT_MEETING_SAFETY,
): MeetingSafetyConfig {
  return mergeMeetingSafety(input, base, true);
}

/**
 * Verifies whether a meeting is trusted using attendee count (large call check),
 * calendar organizer/attendee domains, organization allowed domains, or dedicated
 * vanity meeting hosts. Fails closed.
 */
export function evaluateMeetingTrust(context: MeetingTrustContext): MeetingTrustVerdict {
  const configured = normalizeDomainList(context.trustedDomains);
  const effectiveDomains =
    configured.length > 0 ? configured : normalizeDomainList(context.organizationAllowedDomains);
  const calendar = context.calendarEvent;

  if (calendar) {
    const organizerEmail = calendar.organizerEmail?.trim().toLowerCase() || null;
    const attendeeEmails = (calendar.attendeeEmails ?? [])
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean);
    const attendeeCount = Math.max(calendar.attendeeCount ?? 0, attendeeEmails.length);

    if (effectiveDomains.length > 0) {
      if (!organizerEmail) {
        return { trusted: false, status: "untrusted", reason: "missing_organizer" };
      }
      if (!emailMatchesAllowedDomains(organizerEmail, effectiveDomains)) {
        return { trusted: false, status: "untrusted", reason: "untrusted_organizer" };
      }
      if (attendeeEmails.some((email) => !emailMatchesAllowedDomains(email, effectiveDomains))) {
        return { trusted: false, status: "untrusted", reason: "external_attendees" };
      }
      if (attendeeCount >= LARGE_MEETING_ATTENDEE_THRESHOLD) {
        return { trusted: false, status: "untrusted", reason: "large_meeting" };
      }
      return { trusted: true, status: "trusted", reason: "trusted_domain" };
    }

    if (attendeeCount >= LARGE_MEETING_ATTENDEE_THRESHOLD) {
      return { trusted: false, status: "untrusted", reason: "large_meeting" };
    }

    const actorEmail = context.actorEmail?.trim().toLowerCase() || null;
    const isSelf =
      calendar.organizerIsSelf === true ||
      Boolean(organizerEmail && actorEmail && organizerEmail === actorEmail);
    return isSelf
      ? { trusted: true, status: "trusted", reason: "self_organized" }
      : { trusted: false, status: "untrusted", reason: "unverified_organizer" };
  }

  const hostname = URL.parse(context.meetingUrl)?.hostname.toLowerCase();
  if (
    hostname &&
    !SHARED_MEETING_HOSTS.has(hostname) &&
    !SHARED_ZOOM_CLUSTER.test(hostname) &&
    effectiveDomains.includes(hostname)
  ) {
    return { trusted: true, status: "trusted", reason: "trusted_host" };
  }

  return { trusted: false, status: "untrusted", reason: "unverified_link" };
}

/** Derives enforced backend capabilities from a session's effective safety flags. */
export function meetingSafetyCapabilities(
  safety?: Pick<MeetingSessionSafety, "listenOnly" | "noInteraction" | "cameraOff"> | null,
) {
  const blocked = Boolean(safety?.listenOnly || safety?.noInteraction);
  return {
    allowVoice: !blocked,
    allowChat: !blocked,
    allowCamera: !safety?.cameraOff,
  };
}

/**
 * Resolves effective meeting safety modes, trust verdict, and concrete capability gates.
 * Precedence: routine listen-only > trusted-meeting check (block or downgrade) > explicit config.
 */
export function resolveMeetingSafety(
  config: MeetingSafetyConfig,
  context: MeetingTrustContext,
  options?: { source?: "user" | "routine" },
) {
  const initiatedByRoutine = options?.source === "routine";
  const trust: MeetingTrustVerdict = config.trustedMeetingCheck
    ? evaluateMeetingTrust(context)
    : { trusted: true, status: "unchecked", reason: "check_disabled" };
  const untrusted = config.trustedMeetingCheck && trust.status === "untrusted";
  const blocked = untrusted && config.untrustedPolicy === "block";
  const downgraded = untrusted && !blocked;

  const effective = blocked
    ? { listenOnly: true, noInteraction: true, cameraOff: true }
    : {
        listenOnly: initiatedByRoutine || downgraded || config.listenOnly,
        noInteraction:
          initiatedByRoutine || downgraded || config.noInteraction || config.listenOnly,
        cameraOff: config.cameraOff,
      };
  const alreadySilent = initiatedByRoutine || config.listenOnly || config.noInteraction;

  return {
    allowJoin: !blocked,
    effective,
    capabilities: meetingSafetyCapabilities(effective),
    session: {
      ...effective,
      trustedMeetingCheck: config.trustedMeetingCheck,
      untrustedPolicy: config.untrustedPolicy,
      downgraded: downgraded && !initiatedByRoutine,
      trustStatus: trust.status,
      trustReason: trust.reason,
      awaitingTrustConfirmation: downgraded && !alreadySilent,
      initiatedByRoutine,
    } satisfies MeetingSessionSafety,
  };
}

function defaultSessionSafety(current?: MeetingSessionSafety | null): MeetingSessionSafety {
  return (
    current ?? {
      listenOnly: false,
      trustedMeetingCheck: false,
      untrustedPolicy: "downgrade",
      noInteraction: false,
      cameraOff: false,
      downgraded: false,
      trustStatus: "unchecked",
      trustReason: "check_disabled",
      awaitingTrustConfirmation: false,
      initiatedByRoutine: false,
    }
  );
}

/** Per-meeting safety actions available for a session row, matching meetingCalendarActions. */
export function meetingSafetyActions(
  status: MeetingStatus,
  safety?: MeetingSessionSafety | null,
): MeetingSafetyAction[] {
  if (status !== "scheduled" && !canLeaveMeeting(status)) return [];
  const actions: MeetingSafetyAction[] = [];
  if (!safety?.listenOnly && !safety?.noInteraction) {
    actions.push("disableInteractivity");
  } else if (status === "scheduled" && !safety?.initiatedByRoutine) {
    actions.push("enableInteractivity");
  }
  if (!safety?.cameraOff) actions.push("turnOffCamera");
  if (safety?.awaitingTrustConfirmation) actions.push("confirmTrust");
  return actions;
}

/**
 * Applies a per-meeting safety action to a scheduled or active session.
 * Re-enabling interactivity is permitted only while scheduled; once joining or in the call,
 * the user must quit and add the bot again.
 */
export function applyMeetingSafetyAction(
  status: MeetingStatus,
  current: MeetingSessionSafety | null | undefined,
  action: MeetingSafetyAction,
): { safety: MeetingSessionSafety; requiresRejoin: boolean } {
  if (hasLeftMeeting(status) || status === "failed" || status === "leaving") {
    throw new ClientError("CONFLICT", "This meeting is no longer active.");
  }
  const base = defaultSessionSafety(current);
  switch (action) {
    case "disableInteractivity":
      return {
        safety: {
          ...base,
          listenOnly: true,
          noInteraction: true,
          awaitingTrustConfirmation: false,
        },
        requiresRejoin: false,
      };
    case "enableInteractivity":
      if (status !== "scheduled") {
        throw new ClientError(
          "CONFLICT",
          "Interactivity cannot be re-enabled once the bot is joining or in the meeting. Quit and add it again to turn it back on.",
        );
      }
      if (base.initiatedByRoutine) {
        throw new ClientError("FORBIDDEN", "Meetings started by a routine stay listen-only.");
      }
      return {
        safety: {
          ...base,
          listenOnly: false,
          noInteraction: false,
          downgraded: false,
          awaitingTrustConfirmation: false,
          trustStatus: base.trustStatus === "untrusted" ? "trusted" : base.trustStatus,
        },
        requiresRejoin: false,
      };
    case "turnOffCamera":
      return { safety: { ...base, cameraOff: true }, requiresRejoin: false };
    case "confirmTrust":
      if (base.initiatedByRoutine) {
        throw new ClientError("FORBIDDEN", "Meetings started by a routine stay listen-only.");
      }
      if (status === "scheduled") {
        return {
          safety: {
            ...base,
            listenOnly: false,
            noInteraction: false,
            downgraded: false,
            trustStatus: "trusted",
            awaitingTrustConfirmation: false,
          },
          requiresRejoin: false,
        };
      }
      return {
        safety: { ...base, trustStatus: "trusted", awaitingTrustConfirmation: false },
        requiresRejoin: Boolean(base.listenOnly || base.noInteraction),
      };
  }
}

const UNTRUSTED_REASONS: Partial<Record<MeetingTrustReason, string>> = {
  large_meeting:
    "This meeting was blocked because it is a large call that has not been marked trusted.",
  untrusted_organizer: "This meeting was blocked because its organizer is not on a trusted domain.",
  external_attendees:
    "This meeting was blocked because it includes attendees outside trusted domains.",
  missing_organizer:
    "This meeting was blocked because its organizer could not be verified as trusted.",
  unverified_organizer:
    "This meeting was blocked because its organizer could not be verified as trusted.",
};

export function untrustedMeetingError(reason: MeetingTrustReason): ClientError {
  return new ClientError(
    "FORBIDDEN",
    UNTRUSTED_REASONS[reason] ??
      "This meeting was blocked because the link could not be verified as trusted.",
  );
}

export function hasActiveMeetingSafety(safety?: MeetingSessionSafety | null): boolean {
  return Boolean(
    safety &&
      (safety.listenOnly ||
        safety.noInteraction ||
        safety.cameraOff ||
        safety.downgraded ||
        safety.awaitingTrustConfirmation ||
        safety.initiatedByRoutine ||
        safety.trustedMeetingCheck),
  );
}
