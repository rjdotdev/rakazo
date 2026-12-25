import type { RealtimeFanout } from "@rakazo/adapter-kit";
import type { MeetingService } from "@rakazo/adapters";
import type { configuredMeetingMedia } from "@rakazo/adapters/meeting-media";
import type { Actor } from "@rakazo/contracts";
import { MeetingAudienceSchema } from "@rakazo/contracts";
import { ClientError, deadlineSignal, meetingSpeech } from "@rakazo/core";
import { followSpaceChanges, memberHasModelAccess, runAsSystem, runAsTenant } from "@rakazo/db";
import {
  createMeetingMedia,
  MeetingVoiceMissing,
  meetingVoiceReady,
  requireMeetingVoice,
} from "./meeting-media.js";

type MediaDeps = Parameters<typeof createMeetingMedia>[0];

export function appMeetingMedia(
  deps: Omit<
    MediaDeps,
    "signingSecret" | "publicOrigin" | "loadSession" | "voiceReady" | "followChanges"
  > & {
    config: NonNullable<ReturnType<typeof configuredMeetingMedia>>;
    meetings: Pick<MeetingService, "enabled" | "notify" | "providerId">;
    realtime: RealtimeFanout;
    billingEnabled: boolean;
  },
) {
  const { prisma, config, meetings, realtime } = deps;
  const hasModelAccess = async (actor: Actor) =>
    !deps.billingEnabled || runAsTenant(actor, () => memberHasModelAccess(prisma, actor));
  const bridge = createMeetingMedia({
    ...deps,
    ...config,
    followChanges: (spaceId, signal) => followSpaceChanges(realtime, spaceId, signal),
    voiceReady: async ({ sessionId, actor, botId }, signal) => {
      const ready =
        (await hasModelAccess(actor)) && (await meetingVoiceReady(deps, actor, botId, signal));
      // Connecting a voice later must not start the microphone either.
      if (ready === false) {
        const { count } = await runAsSystem("record that a bot has no voice in a call", () =>
          prisma.meetingSession.updateMany({
            where: {
              id: sessionId,
              OR: [{ speechChoice: null }, { speechChoice: { in: MeetingAudienceSchema.options } }],
            },
            data: { speechChoice: "off" },
          }),
        );
        if (count) await meetings.notify(actor.spaceId);
      }
      return ready;
    },
    loadSession: async (id, page) => {
      const session = await runAsSystem("resolve signed meeting media", async () => {
        const row = await prisma.meetingSession.findFirst({
          where: {
            id,
            provider: meetings.providerId,
            status: { in: ["scheduled", "joining", "waiting", "joined"] },
            closedAt: null,
            expiresAt: { gt: new Date() },
            bot: { archivedAt: null },
            user: { deactivatedAt: null },
            space: { pausedAt: null },
          },
          select: {
            user: { select: { email: true } },
            userId: true,
            spaceId: true,
            botId: true,
            scheduledFor: true,
            speechChoice: true,
            cameraOff: true,
            bot: {
              select: { name: true, speakInInternalMeetings: true, speakInExternalMeetings: true },
            },
            status: true,
          },
        });
        if (!row || !meetings.enabled(row.spaceId)) return null;
        const member = await prisma.spaceMember.findUnique({
          where: { spaceId_userId: { spaceId: row.spaceId, userId: row.userId } },
          select: { id: true },
        });
        if (!member) return null;
        const bookings =
          config.voice &&
          row.scheduledFor &&
          (row.bot.speakInInternalMeetings || row.bot.speakInExternalMeetings)
            ? await prisma.meetingCalendarBooking.findMany({
                where: { sessionId: id },
                select: { internalMeeting: true, largeMeeting: true },
              })
            : [];
        const speech = config.voice ? meetingSpeech(row.bot, row, bookings) : undefined;
        const { speechChoice, cameraOff } = row;
        // Nothing but the owner's own choice starts the microphone of a bot that was silent in this
        // call, so the page records why it is. One that joined without voice never has one.
        const state =
          !config.voice || speechChoice === "muted" || speechChoice === "none"
            ? speechChoice
            : page?.voice === false
              ? "none"
              : !speech
                ? "off"
                : speech.state === "ask"
                  ? "ask"
                  : speechChoice;
        const follows = cameraOff === null && page?.follows;
        if (state !== speechChoice || follows) {
          const { count } = await prisma.meetingSession.updateMany({
            where: { id, speechChoice, cameraOff },
            data: { speechChoice: state, cameraOff: follows ? false : undefined },
          });
          if (count) await meetings.notify(row.spaceId);
        }
        return { ...row, voice: speech?.state === "on" };
      });
      if (!session) return null;
      const actor = {
        spaceId: session.spaceId,
        userId: session.userId,
        email: session.user.email,
        isDeploymentOwner: false,
      };
      return {
        actor,
        botId: session.botId,
        botName: session.bot.name,
        admitted: session.status === "joined",
        voice: session.voice,
        cameraOff: session.cameraOff ?? false,
      };
    },
  });
  return {
    ...bridge,
    /** Refuses a choice to let the bot speak while it has no voice, unless that is not known yet. */
    async requireVoice(actor: Actor, id: string) {
      const { spaceId, userId } = actor;
      const session = await prisma.meetingSession.findFirst({
        where: { id, spaceId, userId, closedAt: null },
        select: { botId: true },
      });
      if (!config.voice || !session) return;
      if (!(await hasModelAccess(actor)))
        throw new ClientError("FORBIDDEN", "An active plan is required to use this bot’s model.");
      try {
        await requireMeetingVoice(deps, actor, session.botId, deadlineSignal(3_000));
      } catch (error) {
        if (error instanceof MeetingVoiceMissing) throw error;
      }
    },
  };
}
