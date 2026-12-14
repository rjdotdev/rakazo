import { i18n } from "@lingui/core";
import {
  applyMeetingControlAction,
  initialMeetingSafety,
  LARGE_MEETING_ATTENDEE_THRESHOLD,
} from "@rakazo/core";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  meetingAttendeesLabel,
  meetingControlActionLabel,
  meetingControlActions,
  meetingSafetyLabel,
  transcriptTime,
} from "./meeting";

beforeAll(() => {
  i18n.activate("en");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([
  [0, "0:00"],
  [-5_000, "0:00"],
  [65_999, "1:05"],
  [3_599_000, "59:59"],
  [3_600_000, "1:00:00"],
  [3_723_000, "1:02:03"],
  [36_005_000, "10:00:05"],
])("shows %i ms into a meeting as %s", (offsetMs, expected) => {
  expect(transcriptTime(offsetMs)).toBe(expected);
});

it("names attendees and says when the list may be partial", () => {
  const attendees = [{ name: "Alex" }, { name: "Sam" }, { name: "Jordan" }];
  expect(meetingAttendeesLabel({ attendees, attendeesComplete: true }, "en")).toBe(
    "Attended by Alex, Sam, and Jordan",
  );
  expect(meetingAttendeesLabel({ attendees, attendeesComplete: false }, "en")).toBe(
    "Attended by Alex, Sam, and Jordan and possibly others",
  );
  expect(meetingAttendeesLabel({ attendees: [], attendeesComplete: false })).toBeUndefined();
});

it("still names attendees on an engine without Intl.ListFormat", () => {
  vi.stubGlobal("Intl", { ...Intl, ListFormat: undefined });
  const attendees = [{ name: "Alex" }, { name: "Sam" }, { name: "Jordan" }];
  expect(meetingAttendeesLabel({ attendees, attendeesComplete: true }, "en")).toBe(
    "Attended by Alex, Sam and Jordan",
  );
  expect(meetingAttendeesLabel({ attendees: [{ name: "Alex" }], attendeesComplete: true })).toBe(
    "Attended by Alex",
  );
});

it("applies Grok Bot meeting controls, large/external trust checks, and routine listen-only", () => {
  const internal = initialMeetingSafety({
    actorEmail: "alice@acme.com",
    organizationAllowedDomains: ["acme.com"],
    calendarEvent: { organizerEmail: "bob@acme.com", attendeeEmails: ["alice@acme.com"] },
  });
  expect(internal).toEqual({
    muted: false,
    cameraOff: false,
    awaitingTrustConfirmation: false,
    initiatedByRoutine: false,
  });
  expect(meetingSafetyLabel(internal)).toBeUndefined();

  const large = initialMeetingSafety({
    actorEmail: "p0@acme.com",
    organizationAllowedDomains: ["acme.com"],
    calendarEvent: {
      organizerEmail: "p0@acme.com",
      attendeeEmails: Array.from(
        { length: LARGE_MEETING_ATTENDEE_THRESHOLD },
        (_, i) => `p${i}@acme.com`,
      ),
    },
  });
  expect(large).toMatchObject({ muted: true, awaitingTrustConfirmation: true });
  expect(meetingSafetyLabel({ ...large, cameraOff: true })).toBe(
    "Muted, Camera off, Trust check needed",
  );

  expect(meetingControlActions("scheduled", large).map(meetingControlActionLabel)).toEqual([
    "Enable interactivity",
    "Turn Off Camera",
    "Trust meeting",
  ]);
  expect(meetingControlActions("joined", large).map(meetingControlActionLabel)).toEqual([
    "Turn Off Camera",
    "Trust meeting",
  ]);

  expect(applyMeetingControlAction("scheduled", large, "enableInteractivity").safety.muted).toBe(
    false,
  );
  expect(() => applyMeetingControlAction("joined", large, "enableInteractivity")).toThrow(
    "Interactivity cannot be re-enabled once the bot is joining or in the meeting.",
  );
  expect(applyMeetingControlAction("joined", large, "confirmTrust")).toMatchObject({
    requiresRejoin: true,
    safety: { muted: true, awaitingTrustConfirmation: false },
  });
  expect(applyMeetingControlAction("joined", internal, "disableInteractivity").safety.muted).toBe(
    true,
  );
  expect(applyMeetingControlAction("joined", internal, "turnOffCamera").safety.cameraOff).toBe(
    true,
  );

  const routine = initialMeetingSafety({}, { source: "routine" });
  expect(routine).toMatchObject({ muted: true, initiatedByRoutine: true });
  expect(meetingControlActions("scheduled", routine)).toEqual(["turnOffCamera"]);
  expect(() => applyMeetingControlAction("scheduled", routine, "enableInteractivity")).toThrow(
    "Meetings started by a routine stay listen-only.",
  );
});
