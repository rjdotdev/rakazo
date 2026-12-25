// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  platform: { OS: "ios", Version: "16.7" as string | number },
  alert: vi.fn(),
  present: vi.fn(),
  request: vi.fn(),
  createEvent: vi.fn(),
}));
vi.mock("react-native", () => ({
  Alert: { alert: native.alert },
  Linking: { openURL: vi.fn() },
  Platform: native.platform,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("expo-calendar/legacy", () => ({
  requestCalendarPermissionsAsync: native.request,
  createEventInCalendarAsync: native.createEvent,
}));
vi.mock("../i18n/i18n", () => ({ useDateLocale: () => "en-US" }));
vi.mock("../native/native", () => ({ useResolvedAppearance: () => "light" }));
vi.mock("./message-action-sheet", () => ({ presentMessageActionSheet: native.present }));

const { useContactLinkMenu } = await import("./contact-link-menu");

async function addToCalendar(os: string, version: string | number, granted: boolean) {
  Object.assign(native.platform, { OS: os, Version: version });
  native.request.mockResolvedValue({ granted });
  let open: ReturnType<typeof useContactLinkMenu>;
  function Host() {
    open = useContactLinkMenu(true);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Host />));
  open!("event:2026-12-18", "Dentist visit");
  native.present.mock.lastCall![0].actions[0].onPress();
  await vi.waitFor(() =>
    expect(native.createEvent.mock.calls.length + native.alert.mock.calls.length).toBe(1),
  );
  await act(async () => root.unmount());
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

it("asks for calendar access before iOS 17, and says what to do when it is refused", async () => {
  await addToCalendar("ios", "16.7", true);
  expect(native.request).toHaveBeenCalledOnce();
  expect(native.createEvent).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Dentist visit" }),
  );
  vi.clearAllMocks();
  await addToCalendar("ios", "16.7", false);
  expect(native.createEvent).not.toHaveBeenCalled();
  expect(native.alert).toHaveBeenCalledExactlyOnceWith(
    "Calendar access is off",
    "Allow calendar access for this app in Settings, then try again.",
  );
});

it.each([
  ["ios", "17.0"],
  ["android", 36],
])("opens the event editor on %s %s without asking", async (os, version) => {
  await addToCalendar(os, version, false);
  expect(native.request).not.toHaveBeenCalled();
  expect(native.createEvent).toHaveBeenCalledOnce();
});
