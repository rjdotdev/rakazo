import { describe, expect, it, vi } from "vitest";
import { wakeRoutine } from "../runs/assembly/run-routines.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import {
  checkRoutineDeviceAvailability,
  formatUnavailableDevicePauseMessage,
  routineRequiresPhoneApp,
} from "./routine-device-availability.js";

function makeWakeDeps(overrides?: {
  routine?: Record<string, unknown>;
  computers?: Array<{
    deviceId: string;
    name: string;
    platform: string;
    connected: boolean;
    pairedAt: string;
    lastSeenAt: string;
  }>;
  grantedPhones?: Array<{ id: string; name: string }>;
  pairedPhones?: Array<{ id: string; name: string }>;
}) {
  const scheduledAt = new Date("2026-01-01T09:00:00.000Z");
  const routine = {
    id: "routine-1",
    spaceId: "space-1",
    botId: "bot-1",
    userId: "user-1",
    threadId: "thread-1",
    memberUserId: null,
    name: "Morning Mac check",
    prompt: "Check local logs on my computer",
    crons: ["0 9 * * *"],
    timezone: "UTC",
    active: true,
    nextRunAt: scheduledAt,
    endsAt: null,
    watch: null,
    computerPromptHash: "hash-approved",
    space: { deletingAt: null, pausedAt: null },
    ...overrides?.routine,
  };
  const updateMany = vi.fn(async () => ({ count: 1 }));
  const taskCreate = vi.fn();
  const runCreate = vi.fn();
  const messageCreate = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
    id: "msg-1",
    ...data,
  }));
  const jobsCancel = vi.fn(async () => undefined);
  const publishSpaceChange = vi.fn(async () => undefined);
  const eventsAppend = vi.fn(async () => ({ seq: 1 }));
  const eventsNotify = vi.fn(async () => undefined);
  const userDeviceFindMany = vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
    if ("grants" in where) return overrides?.grantedPhones ?? [];
    return overrides?.pairedPhones ?? [];
  });

  const deps = {
    prisma: {
      routine: {
        findUnique: vi.fn(async () => routine),
        updateMany,
      },
      user: {
        findUnique: vi.fn(async () => ({ deactivatedAt: null })),
      },
      bot: {
        findUnique: vi.fn(async () => ({
          id: "bot-1",
          name: "Bot",
          archivedAt: null,
          conversationMode: "shared",
          thread: { id: "thread-1", spaceId: "space-1" },
        })),
      },
      thread: {
        findFirst: vi.fn(async () => ({ id: "thread-1", botId: "bot-1", groupId: null })),
        findUnique: vi.fn(async () => ({ id: "thread-1", memberUserId: null })),
      },
      userDevice: {
        findMany: userDeviceFindMany,
      },
      message: {
        create: messageCreate,
      },
      task: { create: taskCreate },
      run: { create: runCreate },
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          message: { create: messageCreate },
          event: { create: eventsAppend },
          thread: {
            update: vi.fn(async () => ({ nextMessageSeq: 2, nextEventSeq: 2, spaceId: "space-1" })),
          },
          spaceMember: { findMany: vi.fn(async () => []) },
          $executeRaw: vi.fn(async () => 0),
          $executeRawUnsafe: vi.fn(async () => 0),
          $queryRaw: vi.fn(async () => []),
          $queryRawUnsafe: vi.fn(async () => []),
        }),
      ),
    },
    userDevices: {
      list: vi.fn(async () => overrides?.computers ?? []),
      connected: vi.fn(async () => null),
      pairedSince: vi.fn(async () => null),
      request: vi.fn(),
    },
    jobs: {
      enqueue: vi.fn(async () => undefined),
      cancel: jobsCancel,
    },
    events: {
      append: eventsAppend,
      notify: eventsNotify,
      publishSpaceChange,
    },
  } as unknown as ExecutorDeps;

  return {
    deps,
    scheduledAt,
    updateMany,
    taskCreate,
    runCreate,
    messageCreate,
    jobsCancel,
    publishSpaceChange,
  };
}

describe("routine device availability", () => {
  it("detects phone app requirements from prompt and tool watch without false positives", () => {
    expect(routineRequiresPhoneApp({ prompt: "Check my phone app usage today" })).toBe(true);
    expect(routineRequiresPhoneApp({ prompt: "Call phone_app_usage for Instagram" })).toBe(true);
    expect(routineRequiresPhoneApp({ prompt: "Summarize screen time on my Android" })).toBe(true);
    expect(
      routineRequiresPhoneApp({
        prompt: "Watch usage",
        watch: { kind: "tool", tool: "phone_app_usage", everyMinutes: 30 },
      }),
    ).toBe(true);
    expect(routineRequiresPhoneApp({ prompt: "Summarize my email inbox" })).toBe(false);
    expect(routineRequiresPhoneApp({ prompt: "Call the restaurant phone number" })).toBe(false);
  });

  it("pauses a paired-Mac routine cleanly and explains in chat when the Mac is offline", async () => {
    const h = makeWakeDeps({
      computers: [
        {
          deviceId: "dev-mac",
          name: "Work MacBook",
          platform: "darwin",
          connected: false,
          pairedAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-01T08:00:00.000Z",
        },
      ],
    });

    await wakeRoutine(h.deps, "routine-1", h.scheduledAt.toISOString());

    expect(h.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ active: false, nextRunAt: null, failurePaused: true }),
      }),
    );
    expect(h.taskCreate).not.toHaveBeenCalled();
    expect(h.runCreate).not.toHaveBeenCalled();
    expect(h.jobsCancel).toHaveBeenCalledOnce();
    expect(h.publishSpaceChange).toHaveBeenCalledWith("space-1", "routines");
    expect(h.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: "bot",
          blocks: [
            expect.objectContaining({
              kind: "text",
              text: expect.stringContaining("Mac (Work MacBook) is offline"),
            }),
          ],
        }),
      }),
    );
  });

  it("pauses a phone-app routine cleanly when no phone has app usage access granted", async () => {
    const h = makeWakeDeps({
      routine: {
        name: "Evening screen time",
        prompt: "Check my phone app usage and summarize top apps",
        computerPromptHash: null,
      },
      grantedPhones: [],
      pairedPhones: [{ id: "phone-1", name: "Pixel 9" }],
    });

    await wakeRoutine(h.deps, "routine-1", h.scheduledAt.toISOString());

    expect(h.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ active: false, nextRunAt: null, failurePaused: true }),
      }),
    );
    expect(h.taskCreate).not.toHaveBeenCalled();
    expect(h.runCreate).not.toHaveBeenCalled();
    expect(h.messageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          blocks: [
            expect.objectContaining({
              kind: "text",
              text: expect.stringContaining(
                "app usage access is turned off on your paired phone (Pixel 9)",
              ),
            }),
          ],
        }),
      }),
    );
  });

  it("reports null when paired computer is online and phone permission is granted", async () => {
    const h = makeWakeDeps({
      routine: {
        prompt: "Check my phone app usage and save a note on my computer",
        computerPromptHash: "hash-approved",
      },
      computers: [
        {
          deviceId: "dev-mac",
          name: "Work MacBook",
          platform: "darwin",
          connected: true,
          pairedAt: "2026-01-01T00:00:00.000Z",
          lastSeenAt: "2026-01-01T08:59:00.000Z",
        },
      ],
      grantedPhones: [{ id: "phone-1", name: "Pixel 9" }],
    });

    const unavailable = await checkRoutineDeviceAvailability(h.deps, {
      userId: "user-1",
      prompt: "Check my phone app usage and save a note on my computer",
      watch: null,
      computerPromptHash: "hash-approved",
    });
    expect(unavailable).toBeNull();

    expect(
      formatUnavailableDevicePauseMessage("Daily", { kind: "computer", reason: "unpaired" }),
    ).toContain("no computer is paired");
    expect(
      formatUnavailableDevicePauseMessage("Daily", { kind: "phone", reason: "unpaired" }),
    ).toContain("no phone is paired");
  });
});
