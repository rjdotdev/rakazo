import type {
  MeetingAudience,
  MeetingCalendarUpcoming,
  MeetingControlChange,
  MeetingControls,
} from "@rakazo/contracts";
import { MeetingAudienceSchema } from "@rakazo/contracts";

type BotSpeech = { speakInInternalMeetings: boolean; speakInExternalMeetings: boolean };
type Booking = { internalMeeting: boolean; largeMeeting: boolean };

function meetingAudience(bookings: readonly Booking[]): MeetingAudience {
  // A pasted link has no booking. Every calendar sharing a bot must agree it is internal.
  if (!bookings.length || bookings.some((booking) => !booking.internalMeeting)) return "external";
  return bookings.some((booking) => booking.largeMeeting) ? "large" : "internal";
}

function meetingSpeechAllowed(bot: BotSpeech, bookings: readonly Booking[]) {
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

/** The upcoming list once a change is saved, so a screen shows it without reading the calendar. */
export function withMeetingControl(
  upcoming: MeetingCalendarUpcoming,
  { id, speech, cameraOff }: { id: string } & MeetingControlChange,
): MeetingCalendarUpcoming {
  const changed = (controls: MeetingControls): MeetingControls => ({
    speech:
      controls.speech && speech
        ? { ...controls.speech, state: speech === "muted" ? "muted" : "on" }
        : controls.speech,
    cameraOff: cameraOff ?? controls.cameraOff,
  });
  return {
    ...upcoming,
    events: upcoming.events.map((event) =>
      event.session?.id === id
        ? { ...event, session: { id, controls: changed(event.session.controls) } }
        : event,
    ),
  };
}
