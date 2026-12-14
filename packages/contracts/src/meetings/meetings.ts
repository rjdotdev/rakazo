import { oc } from "@orpc/contract";
import { z } from "zod";

// The service that hosts the meeting. Product labels live in core's meeting platform catalog.
export const MeetingPlatformSchema = z.enum(["zoom", "google_meet", "microsoft_teams"]);
export type MeetingPlatform = z.infer<typeof MeetingPlatformSchema>;

export const MeetingStatusSchema = z.enum([
  "scheduled",
  "joining",
  "waiting",
  "joined",
  "leaving",
  "processing",
  "ready",
  "failed",
  "ended",
]);
export type MeetingStatus = z.infer<typeof MeetingStatusSchema>;

/** Statuses after the bot has left the call; there is nothing left to leave. */
export const MEETING_LEFT_STATUSES = [
  "processing",
  "ready",
  "ended",
] as const satisfies readonly MeetingStatus[];

export function hasLeftMeeting(status: string): boolean {
  return (MEETING_LEFT_STATUSES as readonly string[]).includes(status);
}

export function canLeaveMeeting(status: MeetingStatus): boolean {
  return status === "joining" || status === "waiting" || status === "joined";
}

export const MeetingTurnSchema = z.object({
  speaker: z.string().max(256),
  startMs: z.number().int().nonnegative(),
  text: z.string().max(32_000),
});
export type MeetingTurn = z.infer<typeof MeetingTurnSchema>;

/** Someone the meeting provider saw in the call, whether or not they spoke. */
const MeetingAttendeeSchema = z.object({
  name: z.string().max(256),
  host: z.boolean().optional(),
  /** Times in the call, from the start of the recording; an open interval had no leave. */
  intervals: z
    .array(
      z.object({
        joinedMs: z.number().int().nonnegative(),
        leftMs: z.number().int().nonnegative().optional(),
      }),
    )
    .max(100),
});
export type MeetingAttendee = z.infer<typeof MeetingAttendeeSchema>;

/** What the provider reported about who attended; `complete` is false when it saw only part. */
export const MeetingAttendanceSchema = z.object({
  attendees: z.array(MeetingAttendeeSchema).max(1000),
  complete: z.boolean(),
});
export type MeetingAttendance = z.infer<typeof MeetingAttendanceSchema>;

const MeetingUntrustedPolicySchema = z.enum(["downgrade", "block"]);
export type MeetingUntrustedPolicy = z.infer<typeof MeetingUntrustedPolicySchema>;

export const MeetingTrustStatusSchema = z.enum(["trusted", "untrusted", "unchecked"]);
export type MeetingTrustStatus = z.infer<typeof MeetingTrustStatusSchema>;

const MeetingTrustReasonSchema = z.enum([
  "check_disabled",
  "trusted_domain",
  "self_organized",
  "trusted_host",
  "large_meeting",
  "unverified_link",
  "missing_organizer",
  "untrusted_organizer",
  "external_attendees",
  "unverified_organizer",
]);
export type MeetingTrustReason = z.infer<typeof MeetingTrustReasonSchema>;

/** Configurable meeting safety modes for a bot or individual join. */
export const MeetingSafetyConfigSchema = z.object({
  /** Join silently to observe and transcribe only (no speaking, chat, or interaction). */
  listenOnly: z.boolean().default(false),
  /** Verify meeting trust (large/external calls) before joining or allowing interactive capabilities. */
  trustedMeetingCheck: z.boolean().default(true),
  /** Whether untrusted meetings are downgraded to listen-only or blocked outright. */
  untrustedPolicy: MeetingUntrustedPolicySchema.default("downgrade"),
  /** Trusted organizer email domains or dedicated vanity meeting hosts (falls back to org allowedDomains). */
  trustedDomains: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  /** Prevent speaking, chat messages, reactions, and interactive bot actions while in a meeting. */
  noInteraction: z.boolean().default(false),
  /** Enforce camera disabled on join and refuse enabling camera output. */
  cameraOff: z.boolean().default(false),
});
export type MeetingSafetyConfig = z.infer<typeof MeetingSafetyConfigSchema>;
export type MeetingSafetyInput = z.input<typeof MeetingSafetyConfigSchema>;

/** Effective safety state enforced for one meeting session after trust evaluation and composition. */
export const MeetingSessionSafetySchema = z.object({
  listenOnly: z.boolean(),
  trustedMeetingCheck: z.boolean(),
  untrustedPolicy: MeetingUntrustedPolicySchema,
  noInteraction: z.boolean(),
  cameraOff: z.boolean(),
  downgraded: z.boolean(),
  trustStatus: MeetingTrustStatusSchema,
  trustReason: MeetingTrustReasonSchema,
  /** True when a large or external call joined listen-only awaiting user trust confirmation. */
  awaitingTrustConfirmation: z.boolean().default(false),
  /** True when a routine sent the bot to the meeting (always listen-only, never answers in chat). */
  initiatedByRoutine: z.boolean().default(false),
});
export type MeetingSessionSafety = z.infer<typeof MeetingSessionSafetySchema>;

const meeting = z.object({
  id: z.string(),
  platform: MeetingPlatformSchema,
  status: MeetingStatusSchema,
  createdAt: z.number(),
  transcriptAvailable: z.boolean(),
  error: z.string().optional(),
  safety: MeetingSessionSafetySchema.optional(),
});

const session = z.object({ id: z.string().min(1).max(128) });
const bot = z.object({ botId: z.string().min(1).max(128) });
const transcript = z.object({
  turns: z.array(MeetingTurnSchema),
  artifactAvailable: z.boolean().optional(),
  /** Absent when the provider reported nobody, as for meetings recorded before this existed. */
  attendees: z.array(MeetingAttendeeSchema).optional(),
  attendeesComplete: z.boolean().optional(),
  safety: MeetingSessionSafetySchema.optional(),
});

export const meetingsRpc = {
  meetings: {
    list: oc.input(bot).output(
      z.object({
        enabled: z.boolean(),
        meetings: z.array(meeting),
        safety: MeetingSafetyConfigSchema.optional(),
        organizationTrustedDomains: z.array(z.string()).optional(),
      }),
    ),
    updateSafety: oc
      .input(bot.extend({ safety: MeetingSafetyConfigSchema }))
      .output(MeetingSafetyConfigSchema),
    setInteractivity: oc
      .input(session.extend({ enabled: z.boolean() }))
      .output(MeetingSessionSafetySchema),
    turnOffCamera: oc.input(session).output(MeetingSessionSafetySchema),
    confirmTrust: oc.input(session).output(
      z.object({
        safety: MeetingSessionSafetySchema,
        requiresRejoin: z.boolean(),
      }),
    ),
    join: oc
      .input(
        bot.extend({
          url: z.string().min(1).max(2048),
          shareTranscript: z.boolean().optional(),
          safety: MeetingSafetyConfigSchema.partial().optional(),
        }),
      )
      .output(z.void()),
    leave: oc.input(session).output(z.void()),
    transcript: oc.input(session).output(transcript),
    shareTranscript: oc.input(session).output(z.void()),
    deleteTranscript: oc.input(session).output(z.void()),
    /**
     * @deprecated Ask in the bot's chat on current clients. Keep this until supported
     * mobile runtimes can all receive a client that no longer calls it.
     */
    ask: oc
      .input(session.extend({ question: z.string().trim().min(1).max(4000) }))
      .output(z.object({ answer: z.string() })),
  },
};
