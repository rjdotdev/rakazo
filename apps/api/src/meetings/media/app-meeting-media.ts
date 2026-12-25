import type { RealtimeFanout } from "@rakazo/adapter-kit";
import type { MeetingService } from "@rakazo/adapters";
import type { configuredMeetingMedia } from "@rakazo/adapters/meeting-media";
import { meetingSpeech } from "@rakazo/core";
import { followSpaceChanges, memberHasModelAccess, runAsSystem, runAsTenant } from "@rakazo/db";
import { createMeetingMedia, meetingVoiceReady } from "./meeting-media.js";

type MediaDeps = Parameters<typeof createMeetingMedia>[0];

export function appMeetingMedia(
  deps: Omit<
    MediaDeps,
    "signingSecret" | "publicOrigin" | "loadSession" | "voiceReady" | "followChanges"
  > & {
    config: NonNullable<ReturnType<typeof configuredMeetingMedia>>;
    meetings: Pick<MeetingService, "enabled" | "providerId">;
    realtime: RealtimeFanout;
    billingEnabled: boolean;
  },
) {
  const { prisma, config, meetings, realtime } = deps;
  return createMeetingMedia({
    ...deps,
    ...config,
    followChanges: (spaceId, signal) => followSpaceChanges(realtime, spaceId, signal),
    voiceReady: async ({ actor, botId }, signal) =>
      (!deps.billingEnabled ||
        (await runAsTenant(actor, () => memberHasModelAccess(prisma, actor)))) &&
      (await meetingVoiceReady(deps, actor, botId, signal)),
    loadSession: async (id) => {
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
        const voice = config.voice && meetingSpeech(row.bot, row, bookings)?.state === "on";
        return { ...row, voice };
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
        cameraOff: session.cameraOff,
      };
    },
  });
}
