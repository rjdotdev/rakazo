import { i18n } from "@lingui/core";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  meetingAttendeesLabel,
  meetingCalendarStatusLabel,
  meetingSafetyConfigSummary,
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

it("formats active meeting safety labels and blocked calendar status", () => {
  expect(
    meetingSafetyLabel({
      listenOnly: true,
      trustedMeetingCheck: true,
      untrustedPolicy: "downgrade",
      noInteraction: true,
      cameraOff: true,
      downgraded: true,
      trustStatus: "untrusted",
      trustReason: "unverified_link",
      awaitingTrustConfirmation: true,
      initiatedByRoutine: false,
    }),
  ).toBe("Muted, Camera off, Trust check needed");

  expect(
    meetingSafetyLabel({
      listenOnly: false,
      trustedMeetingCheck: false,
      untrustedPolicy: "downgrade",
      noInteraction: true,
      cameraOff: false,
      downgraded: false,
      trustStatus: "unchecked",
      trustReason: "check_disabled",
      awaitingTrustConfirmation: false,
      initiatedByRoutine: false,
    }),
  ).toBe("Muted");

  expect(
    meetingSafetyConfigSummary({
      listenOnly: false,
      trustedMeetingCheck: true,
      untrustedPolicy: "block",
      trustedDomains: ["acme.com"],
      noInteraction: false,
      cameraOff: true,
    }),
  ).toBe("Camera off, Trusted only");

  expect(
    meetingCalendarStatusLabel({
      selection: "none",
      scheduled: false,
      blockedBySafety: true,
    }),
  ).toBe("Untrusted");
});
