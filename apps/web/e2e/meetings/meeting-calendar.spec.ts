import { expect, test } from "@playwright/test";
import type { AppBootstrap, MeetingCalendarUpcoming, MeetingControls } from "@rakazo/contracts";
import { captureScreenshot, completeOnboarding, signup } from "../helpers/helpers";

test("a CalDAV calendar can be configured with an app password", async ({ page }, testInfo) => {
  const upcoming: MeetingCalendarUpcoming = {
    available: true,
    connected: false,
    calendarLabel: "CalDAV",
    signIn: "password",
    events: [],
  };
  await page.route("**/rpc/bootstrap", async (route) => {
    const response = await route.fetch();
    if (!response.ok()) {
      await route.fulfill({ response });
      return;
    }
    const body: { json: AppBootstrap } = await response.json();
    body.json.me.meetingsEnabled = true;
    await route.fulfill({ response, json: body });
  });
  await page.route("**/rpc/meetings/list", (route) =>
    route.fulfill({ json: { json: { enabled: true, meetings: [] } } }),
  );
  await page.route("**/rpc/meetingCalendar/status", (route) =>
    route.fulfill({ json: { json: { available: true } } }),
  );
  await page.route("**/rpc/meetingCalendar/upcoming", (route) =>
    route.fulfill({ json: { json: upcoming } }),
  );
  await signup(page, `caldav-${Date.now()}@rakazo.test`, "password12", "Calendar Tester");
  await completeOnboarding(page);
  await page.getByRole("button", { name: "Meetings", exact: true }).click();
  await page.getByRole("button", { name: "Auto-join" }).click();

  const meetings = page.getByRole("dialog", { name: "Meetings" });
  const connect = meetings.getByRole("button", { name: "Connect calendar", exact: true });
  await expect(connect).toBeDisabled();
  await captureScreenshot(page, testInfo, "meeting-calendar-caldav-form");

  await meetings.getByLabel("Server address").fill("https://caldav.example.com");
  await meetings.getByLabel("Username").fill("member@example.com");
  const password = meetings.getByLabel("App password");
  await expect(password).toHaveAttribute("type", "password");
  await password.fill("example-app-password");
  await password.blur();
  await expect(connect).toBeEnabled();
  await captureScreenshot(page, testInfo, "meeting-calendar-caldav-form-filled");
});

test("a recurring meeting is scheduled and one occurrence can be skipped", async ({
  page,
}, testInfo) => {
  await signup(page, `calendar-${Date.now()}@rakazo.test`, "password12", "Calendar Tester");
  await completeOnboarding(page);

  const upcomingRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/meetingCalendar/upcoming")) {
      upcomingRequests.push(request.url());
    }
  });
  const openSchedule = async () => {
    const initial = upcomingRequests.length;
    await page.getByRole("button", { name: "Meetings", exact: true }).click();
    await expect(page.getByRole("button", { name: "Auto-join" })).toBeVisible();
    expect(upcomingRequests).toHaveLength(initial);
    await page.getByRole("button", { name: "Auto-join" }).click();
  };
  // Drop status requests, then let the user's retry hit the real API and emulator.
  const statusRoute = "**/rpc/meetingCalendar/status";
  await page.route(statusRoute, (route) => route.abort());
  await openSchedule();
  const retry = page.getByRole("button", { name: "Try again", exact: true });
  await expect(retry).toBeVisible();
  expect(upcomingRequests).toHaveLength(0);
  await captureScreenshot(page, testInfo, "meeting-calendar-status-retry");
  await page.unroute(statusRoute);
  await retry.click();
  await page.getByRole("button", { name: "Connect Google Calendar" }).click();
  const meetings = page.getByRole("dialog", { name: "Meetings" });
  await expect(meetings.getByRole("heading", { name: "Upcoming meetings" })).toBeVisible();
  await captureScreenshot(page, testInfo, "meeting-calendar-return-from-sign-in");

  const events = page.getByRole("listitem").filter({ hasText: "Design review" });
  const first = events.first();
  const second = events.last();
  const sharingNotice = page.getByText(
    "Choosing a join option shares transcripts with this Space.",
  );
  await expect(sharingNotice).toHaveCount(0);
  await first.getByRole("button", { name: /^Design review,/ }).click();
  await expect(sharingNotice).toBeVisible();
  await captureScreenshot(page, testInfo, "meeting-calendar-sharing-notice");
  await page.getByRole("menuitem", { name: "Join this series" }).click();
  await expect(first.getByRole("button", { name: /^Design review,/ })).toHaveText("Scheduled");
  await expect(second.getByRole("button", { name: /^Design review,/ })).toHaveText("Scheduled");

  await first.getByRole("button", { name: /^Design review,/ }).click();
  await expect(sharingNotice).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Skip this meeting" }).click();
  await expect(first.getByRole("button", { name: /^Design review,/ })).toHaveText("Skipped");
  await expect(second.getByRole("button", { name: /^Design review,/ })).toHaveText("Scheduled");
  await expect(page.getByText("Meeting ended", { exact: true })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "meeting-calendar-series-and-skip");

  const openDisconnect = async () => {
    await page.getByRole("button", { name: "Calendar options" }).click();
    await page.getByRole("menuitem", { name: "Disconnect calendar" }).click();
  };
  const confirmation = page.getByRole("alertdialog", { name: "Disconnect calendar?" });
  await openDisconnect();
  await expect(confirmation).toBeVisible();
  await captureScreenshot(page, testInfo, "meeting-calendar-disconnect-confirmation");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await expect(second.getByRole("button", { name: /^Design review,/ })).toHaveText("Scheduled");
  await openDisconnect();
  await confirmation.getByRole("button", { name: "Disconnect calendar" }).click();
  await expect(page.getByRole("button", { name: "Connect Google Calendar" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Meetings", exact: true })).toBeVisible();
  await expect(meetings).toHaveCount(0);
});

test("the owner controls the bot in one meeting", async ({ page }, testInfo) => {
  let calendarAnswers = Promise.resolve();
  // The offline harness has no public media origin, so the bot has no page in the call to control.
  const now = Date.now();
  const live: MeetingControls = {
    speech: { state: "on", audience: "internal" },
    cameraOff: false,
  };
  const planned: MeetingControls = {
    speech: { state: "ask", audience: "external" },
    cameraOff: false,
  };
  await page.route("**/rpc/meetings/list", (route) =>
    route.fulfill({
      json: {
        json: {
          enabled: true,
          meetings: [
            {
              id: "live",
              platform: "zoom",
              status: "joined",
              createdAt: now,
              transcriptAvailable: false,
              controls: live,
            },
          ],
        },
      },
    }),
  );
  await page.route("**/rpc/meetingCalendar/status", (route) =>
    route.fulfill({ json: { json: { available: true } } }),
  );
  await page.route("**/rpc/meetingCalendar/upcoming", async (route) => {
    await calendarAnswers;
    await route.fulfill({
      json: {
        json: {
          available: true,
          connected: true,
          autoJoin: "off",
          calendarLabel: "Google Calendar",
          events: [
            {
              id: "partner",
              title: "Partner review",
              startsAt: now + 3_600_000,
              endsAt: now + 7_200_000,
              platform: "google_meet",
              recurring: false,
              selection: "once",
              scheduled: true,
              session: { id: "planned", controls: planned },
            },
          ],
        },
      },
    });
  });
  await page.route("**/rpc/meetings/control", async (route) => {
    const { id, speech, cameraOff } = route.request().postDataJSON().json;
    const controls = id === "live" ? live : planned;
    if (speech) controls.speech!.state = speech === "muted" ? "muted" : "on";
    if (cameraOff !== undefined) controls.cameraOff = cameraOff;
    await route.fulfill({ json: { json: null } });
  });
  await signup(page, `meeting-controls-${now}@rakazo.test`, "password12", "Meeting Tester");
  await completeOnboarding(page);
  await page.getByRole("button", { name: "Meetings", exact: true }).click();
  await page.getByRole("button", { name: "Auto-join" }).click();
  const call = page.getByRole("listitem").filter({ hasText: "In the meeting" });
  const partner = page.getByRole("listitem").filter({ hasText: "Partner review" });
  await expect(partner.getByText("Let the bot speak?")).toBeVisible();
  await captureScreenshot(page, testInfo, "meeting-controls-question");

  await partner.getByRole("button", { name: "Let it speak" }).press("Enter");
  await expect(partner.getByText("Let the bot speak?")).toHaveCount(0);
  await expect(partner.getByRole("button", { name: /^Partner review,/ })).toBeFocused();
  // The change shows, and can be undone, while the calendar is still being read again.
  let answer = () => {};
  calendarAnswers = new Promise((resolve) => {
    answer = resolve;
  });
  await partner.getByRole("button", { name: /^Partner review,/ }).click();
  const cameraOff = page.getByRole("menuitem", { name: "Turn camera off" });
  await expect(cameraOff).toBeVisible();
  await captureScreenshot(page, testInfo, "meeting-controls-calendar-menu");
  await cameraOff.click();
  await expect(partner.getByText("Others see a blank tile.")).toBeVisible();
  // The closing menu still shows its items, but Escape would then close the dialog.
  await expect(page.getByRole("menu")).toHaveCount(0);
  await partner.getByRole("button", { name: /^Partner review,/ }).click();
  await expect(page.getByRole("menuitem", { name: "Turn camera on" })).toBeEnabled();
  await page.keyboard.press("Escape");
  answer();

  await call.getByRole("button", { name: "Mute bot" }).press("Enter");
  await expect(call.getByRole("button", { name: "Unmute bot" })).toBeVisible();
  await expect(call.getByRole("button", { name: "Unmute bot" })).toBeFocused();
  await captureScreenshot(page, testInfo, "meeting-controls-muted");
});
