import type { Actor, MeetingControlChange, MeetingControls } from "@rakazo/contracts";
import { MeetingAudienceSchema } from "@rakazo/contracts";
import { meetingSpeech } from "@rakazo/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@rakazo/db";
import { runAsSystem, runAsSystemInTransaction, withTransactionRetry } from "@rakazo/db";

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
        select: {
          id: true,
          status: true,
          scheduledFor: true,
          speechChoice: true,
          cameraOff: true,
        },
      }),
      prisma.meetingCalendarBooking.findMany({
        where: { sessionId: { in: ids } },
        select: { sessionId: true, internalMeeting: true, largeMeeting: true },
      }),
    ]);
    if (!bot) return;
    for (const session of sessions) {
      const booked = bookings.filter((booking) => booking.sessionId === session.id);
      // A bot that has not joined yet will open the current page.
      const cameraOff = session.cameraOff ?? (session.status === "scheduled" ? false : null);
      const speech = (speechChoice = session.speechChoice) =>
        meetingSpeech(bot, { ...session, speechChoice }, booked);
      // A page of the previous release does not record that the settings keep it silent.
      const silent = cameraOff === null && !session.speechChoice ? speech("off") : undefined;
      controls.set(session.id, {
        speech: liveVoice ? (speech() ?? silent) : undefined,
        cameraOff,
      });
    }
  });
  return controls;
}

/** False when the caller owns no such meeting, or its page in the call cannot make the change. */
export async function changeMeetingControls(
  { prisma, events }: { prisma: PrismaClient; events: ThreadEvents },
  owner: Owner,
  id: string,
  change: MeetingControlChange,
) {
  const chosenAt = new Date();
  const data = {
    ...(change.speech && { speechChoice: change.speech, speechChosenAt: chosenAt }),
    ...(change.cameraOff !== undefined && {
      cameraOff: change.cameraOff,
      cameraChosenAt: chosenAt,
    }),
  };
  // A calendar sync may lock both bookings in the other order.
  const changed = await withTransactionRetry(() =>
    prisma.$transaction(async (tx) => {
      const { count } = await tx.meetingSession.updateMany({
        where: {
          id,
          ...controllable(owner),
          // Every page obeys a mute, because the server refuses the next words.
          ...((change.speech !== "muted" || change.cameraOff !== undefined) && {
            OR: [{ cameraOff: { not: null } }, { status: "scheduled" }],
          }),
        },
        data,
      });
      // Another calendar may have booked the moved meeting already. There this can only silence.
      const silenced = {
        ...(change.speech === "muted" && { speechChoice: "muted", speechChosenAt: chosenAt }),
        ...(change.cameraOff && { cameraOff: true, cameraChosenAt: chosenAt }),
      };
      if (count && Object.keys(silenced).length)
        await runAsSystemInTransaction(tx, "pass a mute on to the moved meeting", async () => {
          const { botId, bookedEvents, createdAt } = await tx.meetingSession.findUniqueOrThrow({
            where: { id },
            select: { botId: true, bookedEvents: true, createdAt: true },
          });
          await tx.meetingSession.updateMany({
            where: {
              spaceId: owner.spaceId,
              botId,
              closedAt: null,
              createdAt: { gt: createdAt },
              bookedEvents: { hasSome: bookedEvents },
            },
            data: silenced,
          });
        });
      return count > 0;
    }),
  );
  if (!changed) return false;
  await events.publishSpaceChange?.(owner.spaceId, "meetings");
  return true;
}

/** The choices a meeting keeps when its bot is booked again or handed to another owner. */
export function keptMeetingControls(
  session: { userId: string; speechChoice: string | null; cameraOff: boolean | null },
  userId: string,
) {
  const { speechChoice } = session;
  const accepted = MeetingAudienceSchema.safeParse(speechChoice).success;
  // A new owner has not accepted this meeting's audience, but a mute still stands.
  const kept = speechChoice === "muted" || (session.userId === userId && accepted);
  return { speechChoice: kept ? speechChoice : null, cameraOff: session.cameraOff ?? false };
}

/**
 * How the owner held the bot back in a call when that call ended: by muting it, or by leaving its
 * question unanswered.
 */
export function heldBackInMeeting(session: {
  speechChoice?: string | null;
  cameraOff?: boolean | null;
}) {
  return {
    muted: ["muted", "ask"].includes(session.speechChoice ?? ""),
    cameraOff: Boolean(session.cameraOff),
  };
}
