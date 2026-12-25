import type { MeetingAudience, MeetingControls } from "@rakazo/contracts";
import { MeetingAudienceSchema } from "@rakazo/contracts";

type BotSpeech = { speakInInternalMeetings: boolean; speakInExternalMeetings: boolean };
type Booking = { internalMeeting: boolean; largeMeeting: boolean };

function meetingAudience(bookings: readonly Booking[]): MeetingAudience {
  // A pasted link has no booking. Every calendar sharing a bot must agree it is internal.
  if (!bookings.length || bookings.some((booking) => !booking.internalMeeting)) return "external";
  return bookings.some((booking) => booking.largeMeeting) ? "large" : "internal";
}

export function meetingSpeechAllowed(bot: BotSpeech, bookings: readonly Booking[]) {
  return meetingAudience(bookings) === "external"
    ? bot.speakInExternalMeetings
    : bot.speakInInternalMeetings;
}

/** Undefined or "off" when its settings or page keep the bot silent, which no choice here changes. */
export function meetingSpeech(
  bot: BotSpeech,
  session: { scheduledFor: Date | null; speechChoice: string | null },
  bookings: readonly Booking[],
): MeetingControls["speech"] {
  if (session.speechChoice === "none") return undefined;
  const audience = meetingAudience(bookings);
  const muted = session.speechChoice === "muted" || session.speechChoice === "off";
  if (!meetingSpeechAllowed(bot, bookings)) return muted ? { state: "off", audience } : undefined;
  if (muted) return { state: "muted", audience };
  if (session.speechChoice === "ask") return { state: "ask", audience };
  // The owner chose to paste a link. A calendar booking still needs them to accept its audience.
  const accepted = session.speechChoice ?? (session.scheduledFor ? "internal" : "external");
  const audiences: readonly string[] = MeetingAudienceSchema.options;
  return {
    state: audiences.indexOf(accepted) < audiences.indexOf(audience) ? "ask" : "on",
    audience,
  };
}
