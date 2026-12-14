import { describe, expect, it } from "vitest";
import {
  applyMeetingSafetyAction,
  DEFAULT_MEETING_SAFETY,
  evaluateMeetingTrust,
  hasActiveMeetingSafety,
  LARGE_MEETING_ATTENDEE_THRESHOLD,
  meetingSafetyActions,
  meetingSafetyCapabilities,
  normalizeMeetingSafety,
  parseMeetingSafety,
  resolveMeetingSafety,
  untrustedMeetingError,
} from "./meeting-safety.js";

describe("meeting safety config normalization and validation", () => {
  it("normalizes, lowercases, strips leading @, and deduplicates trusted domains", () => {
    expect(
      parseMeetingSafety({
        listenOnly: true,
        trustedDomains: [" @Acme.COM ", "acme.com", "Partner.org"],
      }),
    ).toEqual({
      ...DEFAULT_MEETING_SAFETY,
      listenOnly: true,
      trustedDomains: ["acme.com", "partner.org"],
    });
  });

  it("rejects invalid domains in parseMeetingSafety and drops them in normalizeMeetingSafety", () => {
    expect(() => parseMeetingSafety({ trustedDomains: ["*.acme.com"] })).toThrow(
      "Enter a valid domain such as example.com.",
    );
    expect(() => parseMeetingSafety({ trustedDomains: ["https://acme.com/path"] })).toThrow(
      "Enter a valid domain such as example.com.",
    );
    expect(
      normalizeMeetingSafety({ trustedDomains: ["good.example", "not a domain", "GOOD.EXAMPLE"] })
        .trustedDomains,
    ).toEqual(["good.example"]);
  });
});

describe("trusted-meeting check evaluation", () => {
  const meetUrl = "https://meet.google.com/abc-defg-hij";

  it("trusts small internal calendar calls and falls back to organization domains", () => {
    expect(
      evaluateMeetingTrust({
        meetingUrl: meetUrl,
        actorEmail: "alice@acme.com",
        trustedDomains: [],
        organizationAllowedDomains: ["acme.com"],
        calendarEvent: {
          organizerEmail: "bob@acme.com",
          attendeeEmails: ["alice@acme.com", "carol@acme.com"],
        },
      }),
    ).toEqual({ trusted: true, status: "trusted", reason: "trusted_domain" });
  });

  it("marks large calls (>= threshold) untrusted even when all attendees are internal", () => {
    const attendees = Array.from(
      { length: LARGE_MEETING_ATTENDEE_THRESHOLD },
      (_, i) => `person${i}@acme.com`,
    );
    expect(
      evaluateMeetingTrust({
        meetingUrl: meetUrl,
        actorEmail: "person0@acme.com",
        trustedDomains: ["acme.com"],
        calendarEvent: { organizerEmail: "person0@acme.com", attendeeEmails: attendees },
      }),
    ).toEqual({ trusted: false, status: "untrusted", reason: "large_meeting" });
  });

  it("fails closed for external attendees, unverified links, and shared hosts", () => {
    expect(
      evaluateMeetingTrust({
        meetingUrl: meetUrl,
        trustedDomains: ["acme.com"],
        calendarEvent: {
          organizerEmail: "bob@acme.com",
          attendeeEmails: ["bob@acme.com", "guest@other.org"],
        },
      }),
    ).toEqual({ trusted: false, status: "untrusted", reason: "external_attendees" });

    expect(
      evaluateMeetingTrust({
        meetingUrl: "https://meet.google.com/abc-defg-hij",
        trustedDomains: ["meet.google.com"],
      }),
    ).toEqual({ trusted: false, status: "untrusted", reason: "unverified_link" });

    expect(
      evaluateMeetingTrust({
        meetingUrl: "https://acme.zoom.us/j/123456789",
        trustedDomains: ["acme.zoom.us"],
      }),
    ).toEqual({ trusted: true, status: "trusted", reason: "trusted_host" });
  });

  it("trusts small self-organized calendar meetings when no domain list is configured", () => {
    expect(
      evaluateMeetingTrust({
        meetingUrl: meetUrl,
        actorEmail: "me@example.org",
        trustedDomains: [],
        calendarEvent: { organizerEmail: "me@example.org", attendeeCount: 2 },
      }),
    ).toEqual({ trusted: true, status: "trusted", reason: "self_organized" });
  });
});

describe("meeting safety resolution and Grok parity actions", () => {
  const url = "https://meet.google.com/abc-defg-hij";

  it("forces routine-initiated joins listen-only without awaiting trust confirmation", () => {
    const resolved = resolveMeetingSafety(
      { ...DEFAULT_MEETING_SAFETY, trustedMeetingCheck: false },
      { meetingUrl: url, trustedDomains: [] },
      { source: "routine" },
    );
    expect(resolved.allowJoin).toBe(true);
    expect(resolved.capabilities).toEqual({
      allowVoice: false,
      allowChat: false,
      allowCamera: true,
    });
    expect(resolved.session).toMatchObject({
      listenOnly: true,
      noInteraction: true,
      initiatedByRoutine: true,
      awaitingTrustConfirmation: false,
    });
  });

  it("blocks or downgrades untrusted meetings according to untrustedPolicy", () => {
    const blocked = resolveMeetingSafety(
      { ...DEFAULT_MEETING_SAFETY, untrustedPolicy: "block" },
      { meetingUrl: url, trustedDomains: ["acme.com"] },
    );
    expect(blocked.allowJoin).toBe(false);
    expect(untrustedMeetingError(blocked.session.trustReason).kind).toBe("FORBIDDEN");

    const downgraded = resolveMeetingSafety(
      { ...DEFAULT_MEETING_SAFETY, untrustedPolicy: "downgrade", cameraOff: true },
      { meetingUrl: url, trustedDomains: ["acme.com"] },
    );
    expect(downgraded.allowJoin).toBe(true);
    expect(downgraded.capabilities).toEqual({
      allowVoice: false,
      allowChat: false,
      allowCamera: false,
    });
    expect(downgraded.session).toMatchObject({
      listenOnly: true,
      noInteraction: true,
      downgraded: true,
      awaitingTrustConfirmation: true,
    });
    expect(hasActiveMeetingSafety(downgraded.session)).toBe(true);
    expect(meetingSafetyCapabilities(null)).toEqual({
      allowVoice: true,
      allowChat: true,
      allowCamera: true,
    });
  });

  it("exposes scheduled-only Enable interactivity and enforces live-call rejoin rules", () => {
    const downgraded = resolveMeetingSafety(DEFAULT_MEETING_SAFETY, {
      meetingUrl: url,
      trustedDomains: ["acme.com"],
    }).session;

    expect(meetingSafetyActions("scheduled", downgraded)).toEqual([
      "enableInteractivity",
      "turnOffCamera",
      "confirmTrust",
    ]);
    expect(meetingSafetyActions("joined", downgraded)).toEqual(["turnOffCamera", "confirmTrust"]);
    expect(meetingSafetyActions("ended", downgraded)).toEqual([]);

    const enabledBeforeJoin = applyMeetingSafetyAction(
      "scheduled",
      downgraded,
      "enableInteractivity",
    );
    expect(enabledBeforeJoin.safety).toMatchObject({
      listenOnly: false,
      noInteraction: false,
      trustStatus: "trusted",
      awaitingTrustConfirmation: false,
    });

    expect(() => applyMeetingSafetyAction("joined", downgraded, "enableInteractivity")).toThrow(
      "Interactivity cannot be re-enabled once the bot is joining or in the meeting.",
    );

    const liveTrust = applyMeetingSafetyAction("joined", downgraded, "confirmTrust");
    expect(liveTrust.requiresRejoin).toBe(true);
    expect(liveTrust.safety).toMatchObject({
      trustStatus: "trusted",
      awaitingTrustConfirmation: false,
      listenOnly: true,
    });

    const disabled = applyMeetingSafetyAction(
      "joined",
      enabledBeforeJoin.safety,
      "disableInteractivity",
    );
    expect(disabled.safety).toMatchObject({ listenOnly: true, noInteraction: true });

    const cameraOff = applyMeetingSafetyAction("joined", disabled.safety, "turnOffCamera");
    expect(cameraOff.safety.cameraOff).toBe(true);

    expect(() => applyMeetingSafetyAction("ended", disabled.safety, "turnOffCamera")).toThrow(
      "This meeting is no longer active.",
    );
  });

  it("keeps routine meetings permanently listen-only", () => {
    const routine = resolveMeetingSafety(
      DEFAULT_MEETING_SAFETY,
      { meetingUrl: url, trustedDomains: [] },
      { source: "routine" },
    ).session;
    expect(meetingSafetyActions("scheduled", routine)).toEqual(["turnOffCamera"]);
    expect(() => applyMeetingSafetyAction("scheduled", routine, "enableInteractivity")).toThrow(
      "Meetings started by a routine stay listen-only.",
    );
  });
});
