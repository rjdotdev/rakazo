// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MeetingsDialog from "./meetings-dialog";

const { list, savedSafety, setInteractivity, turnOffCamera, confirmTrust, toggleGroupPick } =
  vi.hoisted(() => ({
    list: vi.fn(),
    savedSafety: vi.fn(),
    setInteractivity: vi.fn(),
    turnOffCamera: vi.fn(),
    confirmTrust: vi.fn(),
    toggleGroupPick: { current: undefined as ((values: string[]) => void) | undefined },
  }));
vi.mock("../../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    meetings: {
      list: {
        queryOptions: ({ input }: { input: { botId: string } }) => ({
          queryKey: ["offline-meetings", input.botId],
          queryFn: () => list(input),
        }),
      },
    },
    meetingCalendar: {
      upcoming: {
        queryKey: ({ input }: { input: { botId: string } }) => ["calendar", input.botId],
      },
    },
  }),
  useSave: ({
    save,
  }: {
    save: (
      input: unknown,
      rpc: {
        meetings: {
          updateSafety: typeof savedSafety;
          setInteractivity: typeof setInteractivity;
          turnOffCamera: typeof turnOffCamera;
          confirmTrust: typeof confirmTrust;
        };
      },
    ) => unknown;
  }) => ({
    pending: false,
    error: null,
    reset: vi.fn(),
    run: (input: unknown) =>
      save(input, {
        meetings: {
          updateSafety: savedSafety,
          setInteractivity,
          turnOffCamera,
          confirmTrust,
        },
      }),
  }),
}));
vi.mock("@rakazo/ui-web", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Button: ({
      size: _size,
      variant: _variant,
      ...props
    }: ComponentProps<"button"> & {
      size?: string;
      variant?: string;
    }) => <button {...props} />,
    Dialog: Container,
    DialogClose: Container,
    cn: (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" "),
    DialogContent: Container,
    DialogHeader: Container,
    DialogTitle: Container,
    DropdownMenu: Container,
    DropdownMenuContent: Container,
    DropdownMenuItem: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
      <button type="button" role="menuitem" onClick={onClick}>
        {children}
      </button>
    ),
    DropdownMenuTrigger: ({
      children,
      "aria-label": ariaLabel,
    }: {
      children?: ReactNode;
      "aria-label"?: string;
    }) => (
      <button type="button" aria-label={ariaLabel}>
        {children}
      </button>
    ),
    Input: ({ size: _size, ...props }: ComponentProps<"input"> & { size?: string }) => (
      <input {...props} />
    ),
    Label: ({ children, htmlFor, ...props }: ComponentProps<"label">) => (
      <label htmlFor={htmlFor} {...props}>
        {children}
      </label>
    ),
    SectionHeading: ({ children, className }: { children?: ReactNode; className?: string }) => (
      <div className={className}>{children}</div>
    ),
    Switch: ({
      id,
      checked,
      disabled,
      onCheckedChange,
    }: {
      id?: string;
      checked?: boolean;
      disabled?: boolean;
      onCheckedChange?: (checked: boolean) => void;
    }) => (
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-checked={Boolean(checked)}
        checked={Boolean(checked)}
        disabled={disabled}
        onChange={(event) => onCheckedChange?.(event.target.checked)}
      />
    ),
    ToggleGroup: ({
      children,
      value,
      onValueChange,
      "aria-label": ariaLabel,
    }: {
      children?: ReactNode;
      value?: string[];
      onValueChange?: (values: string[]) => void;
      "aria-label"?: string;
    }) => {
      toggleGroupPick.current = onValueChange;
      return (
        <fieldset aria-label={ariaLabel} data-value={value?.[0] ?? ""}>
          {children}
        </fieldset>
      );
    },
    ToggleGroupItem: ({ value, children }: { value: string; children?: ReactNode }) => (
      <button
        type="button"
        data-item-value={value}
        onClick={() => toggleGroupPick.current?.([value])}
      >
        {children}
      </button>
    ),
  };
});
vi.mock("./meeting-calendar", () => ({
  MeetingCalendar: () => null,
}));
vi.mock("./meeting-transcript", () => ({
  MeetingTranscript: ({ id }: { id: string }) => <output data-testid="transcript-id">{id}</output>,
}));

const firstTime = Date.parse("2026-11-18T12:00:00.000Z");
const secondTime = Date.parse("2026-11-19T18:00:00.000Z");
const meetings = [
  {
    id: "first",
    platform: "zoom",
    status: "ready",
    transcriptAvailable: true,
    createdAt: firstTime,
  },
  {
    id: "second",
    platform: "zoom",
    status: "ready",
    transcriptAvailable: true,
    createdAt: secondTime,
  },
  {
    id: "no-transcript",
    platform: "google_meet",
    status: "ended",
    transcriptAvailable: false,
    createdAt: secondTime,
  },
];

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  notifyManager.setScheduler((callback) => callback());
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  list.mockResolvedValue({ enabled: false, meetings });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  client.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  i18n.activate("en");
});

it.each(["en", "fr"])("names transcripts using their platform and %s row date", async (locale) => {
  i18n.load(locale, {});
  i18n.activate(locale);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MeetingsDialog botId="offline-bot" showCalendar={false} onClose={vi.fn()} />
      </QueryClientProvider>,
    ),
  );
  await act(flush);

  const rows = [...host.querySelectorAll("li")];
  const buttons = rows.map((row) => row.querySelector("button"));
  expect(rows).toHaveLength(3);
  expect(buttons.map((button) => button?.textContent ?? null)).toEqual([
    "View transcript",
    "View transcript",
    null,
  ]);
  const times = [firstTime, secondTime].map((ms) =>
    new Date(ms).toLocaleString(locale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }),
  );
  expect(rows[0]?.textContent).toContain(times[0]);
  expect(rows[1]?.textContent).toContain(times[1]);
  expect(buttons.map((button) => button?.getAttribute("aria-label") ?? null)).toEqual([
    `View transcript: Zoom, ${times[0]}`,
    `View transcript: Zoom, ${times[1]}`,
    null,
  ]);

  await act(async () => buttons[1]?.click());
  expect(host.querySelector('[data-testid="transcript-id"]')?.textContent).toBe("second");
  expect(list).toHaveBeenCalledExactlyOnceWith({ botId: "offline-bot" });
});

it("renders meeting safety controls, enforces listen-only precedence, and saves changes", async () => {
  list.mockResolvedValue({
    enabled: true,
    safety: {
      listenOnly: true,
      trustedMeetingCheck: true,
      untrustedPolicy: "downgrade",
      trustedDomains: ["acme.com"],
      noInteraction: false,
      cameraOff: true,
    },
    organizationTrustedDomains: ["org.example"],
    meetings: [
      {
        id: "safe-call",
        platform: "google_meet",
        status: "joined",
        transcriptAvailable: false,
        createdAt: firstTime,
        safety: {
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
        },
      },
      {
        id: "live-interactive",
        platform: "zoom",
        status: "joined",
        transcriptAvailable: false,
        createdAt: secondTime,
        safety: {
          listenOnly: false,
          trustedMeetingCheck: true,
          untrustedPolicy: "downgrade",
          noInteraction: false,
          cameraOff: false,
          downgraded: false,
          trustStatus: "trusted",
          trustReason: "trusted_domain",
          awaitingTrustConfirmation: false,
          initiatedByRoutine: false,
        },
      },
    ],
  });

  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MeetingsDialog botId="bot-1" showCalendar={false} onClose={vi.fn()} />
      </QueryClientProvider>,
    ),
  );
  await act(flush);

  expect(host.textContent).toContain("Muted, Camera off, Trust check needed");
  expect(host.textContent).toContain("Listen-only, Camera off, Trusted only");
  // Active calls offer Disable interactivity, Turn Off Camera, and Trust meeting, never Enable interactivity.
  expect(host.textContent).toContain("Disable interactivity");
  expect(host.textContent).toContain("Turn Off Camera");
  expect(host.textContent).toContain("Trust meeting");
  expect(host.textContent).not.toContain("Enable interactivity");

  const disableItem = [...host.querySelectorAll('[role="menuitem"]')].find((b) =>
    b.textContent?.includes("Disable interactivity"),
  ) as HTMLButtonElement | undefined;
  await act(async () => disableItem?.click());
  expect(setInteractivity).toHaveBeenCalledWith({ id: "live-interactive", enabled: false });

  const cameraOffItem = [...host.querySelectorAll('[role="menuitem"]')].find((b) =>
    b.textContent?.includes("Turn Off Camera"),
  ) as HTMLButtonElement | undefined;
  await act(async () => cameraOffItem?.click());
  expect(turnOffCamera).toHaveBeenCalledWith({ id: "live-interactive" });

  const trustItem = [...host.querySelectorAll('[role="menuitem"]')].find((b) =>
    b.textContent?.includes("Trust meeting"),
  ) as HTMLButtonElement | undefined;
  await act(async () => trustItem?.click());
  expect(confirmTrust).toHaveBeenCalledWith({ id: "safe-call" });

  const safetyToggle = [...host.querySelectorAll("button")].find((b) =>
    b.textContent?.includes("Safety"),
  );
  await act(async () => safetyToggle?.click());

  const switches = [...host.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
  expect(switches).toHaveLength(4);
  // Listen-only forces No interaction checked and disabled.
  expect(switches[0]?.checked).toBe(true);
  expect(switches[1]?.checked).toBe(true);
  expect(switches[1]?.disabled).toBe(true);
  expect(switches[2]?.checked).toBe(true);
  expect(switches[3]?.checked).toBe(true);

  const blockButton = [...host.querySelectorAll("button")].find(
    (b) => b.getAttribute("data-item-value") === "block",
  );
  await act(async () => blockButton?.click());
  expect(savedSafety).toHaveBeenCalledWith({
    botId: "bot-1",
    safety: expect.objectContaining({ untrustedPolicy: "block" }),
  });
});
