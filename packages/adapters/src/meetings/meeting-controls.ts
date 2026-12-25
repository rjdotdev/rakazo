import type { Actor, MeetingControlChange, MeetingControls } from "@rakazo/contracts";
import { meetingSpeech } from "@rakazo/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import { meetingCalendarScope } from "./calendar/calendar-notifications.js";

type Owner = Pick<Actor, "spaceId" | "userId">;

function controllable({ spaceId, userId }: Owner) {
  return {
    spaceId,
    userId,
    closedAt: null,
    status: { in: ["scheduled", "joining", "waiting", "joined"] },
  } satisfies Prisma.MeetingSessionWhereInput;
}

/** What the owner can change in each of these meetings, leaving out those that are over. */
export async function readMeetingControls(
  deps: { prisma: PrismaClient; buildJoin?: unknown; liveVoice?: boolean },
  owner: Owner,
  botId: string,
  ids: string[],
) {
  const { prisma, buildJoin, liveVoice } = deps;
  const controls = new Map<string, MeetingControls>();
  // Without its page in the call, the bot has neither a voice nor a tile.
  if (!buildJoin || !ids.length) return controls;
  await runAsSystem("read controls of owned meetings", async () => {
    const [bot, sessions, bookings] = await Promise.all([
      prisma.bot.findFirst({
        where: { id: botId, spaceId: owner.spaceId },
        select: { speakInInternalMeetings: true, speakInExternalMeetings: true },
      }),
      prisma.meetingSession.findMany({
        where: { id: { in: ids }, ...controllable(owner), botId },
        select: { id: true, scheduledFor: true, speechChoice: true, cameraOff: true },
      }),
      prisma.meetingCalendarBooking.findMany({
        where: { sessionId: { in: ids } },
        select: { sessionId: true, internalMeeting: true, largeMeeting: true },
      }),
    ]);
    if (!bot) return;
    for (const session of sessions) {
      const booked = bookings.filter((booking) => booking.sessionId === session.id);
      controls.set(session.id, {
        speech: liveVoice ? meetingSpeech(bot, session, booked) : undefined,
        cameraOff: session.cameraOff,
      });
    }
  });
  return controls;
}

/** False when the caller owns no such meeting that is still ahead or running. */
export async function changeMeetingControls(
  { prisma, events }: { prisma: PrismaClient; events: ThreadEvents },
  owner: Owner,
  id: string,
  change: MeetingControlChange,
) {
  const { count } = await prisma.meetingSession.updateMany({
    where: { id, ...controllable(owner) },
    data: { speechChoice: change.speech, cameraOff: change.cameraOff },
  });
  if (!count) return false;
  await events.publishSpaceChange?.(owner.spaceId, "meetings");
  await events.publishSpaceChange?.(
    meetingCalendarScope(owner.spaceId, owner.userId),
    "meetingCalendar",
  );
  return true;
}

/** The choices a meeting keeps when its bot is booked again or handed to another owner. */
export function keptMeetingControls(
  session: { userId: string; speechChoice: string | null; cameraOff: boolean },
  userId: string,
) {
  // A new owner has not accepted this meeting's audience, but a mute still stands.
  const kept = session.userId === userId || session.speechChoice === "muted";
  return { speechChoice: kept ? session.speechChoice : null, cameraOff: session.cameraOff };
}
