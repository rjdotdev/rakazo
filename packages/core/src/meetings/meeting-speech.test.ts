import { expect, it } from "vitest";
import { meetingSpeech } from "./meeting-speech.js";

const allowed = { speakInInternalMeetings: true, speakInExternalMeetings: true };
const internal = { internalMeeting: true, largeMeeting: false };
const large = { internalMeeting: true, largeMeeting: true };
const external = { internalMeeting: false, largeMeeting: false };
const booked = (speechChoice: string | null = null) => ({ scheduledFor: new Date(), speechChoice });
const pasted = { scheduledFor: null, speechChoice: null };

it("asks before speaking in external and large calendar meetings only", () => {
  expect(meetingSpeech(allowed, booked(), [internal])?.state).toBe("on");
  expect(meetingSpeech(allowed, booked(), [large])).toEqual({ state: "ask", audience: "large" });
  for (const bookings of [[external], [internal, external], []])
    expect(meetingSpeech(allowed, booked(), bookings)).toEqual({
      state: "ask",
      audience: "external",
    });
  expect(meetingSpeech(allowed, pasted, [])?.state).toBe("on");
});

it("never lets a choice for one meeting pass the bot's own setting", () => {
  const internalOnly = { speakInInternalMeetings: true, speakInExternalMeetings: false };
  expect(meetingSpeech(internalOnly, booked("external"), [external])).toBeUndefined();
  expect(meetingSpeech(internalOnly, { ...pasted, speechChoice: "external" }, [])).toBeUndefined();
  expect(meetingSpeech(internalOnly, booked("muted"), [internal])?.state).toBe("muted");
});

it("asks again only when a later guest makes the meeting more exposed than the owner accepted", () => {
  expect(meetingSpeech(allowed, booked("large"), [large])?.state).toBe("on");
  expect(meetingSpeech(allowed, booked("large"), [external])?.state).toBe("ask");
  expect(meetingSpeech(allowed, booked("external"), [large])?.state).toBe("on");
  expect(meetingSpeech(allowed, booked("muted"), [external])?.state).toBe("muted");
});

it("keeps a call that joined silent waiting for its owner when settings or guests change", () => {
  expect(meetingSpeech(allowed, booked("ask"), [internal])?.state).toBe("ask");
  expect(meetingSpeech(allowed, booked("off"), [internal])?.state).toBe("muted");
});
