import type { JobPublisher } from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { PhoneCallsDisabledError } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { TelephonyEmulator } from "../providers/telephony/emulator/telephony-emulator.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { preparePlaceCall } from "../runs/tools/run-tools-phone-calls.js";
import { acquirePhoneLine } from "./phone-call-line.js";
import { PhoneCallService } from "./phone-call-service.js";
import { phoneCallToolAccess } from "./phone-call-tool-access.js";

function policyPrisma(allowPhoneCalls: boolean, overrides: Record<string, unknown> = {}) {
  return {
    space: {
      findUniqueOrThrow: vi.fn(async () => ({ organization: { allowPhoneCalls } })),
    },
    ...overrides,
  } as unknown as PrismaClient;
}

describe("organization allowPhoneCalls policy", () => {
  it("refuses PhoneCallService.place without buying a line or dialing when disabled", async () => {
    const telephony = new TelephonyEmulator();
    const buy = vi.spyOn(telephony, "buyNumber");
    const dial = vi.spyOn(telephony, "placeCall");
    const findCall = vi.fn(async () => null);
    const service = new PhoneCallService({
      prisma: policyPrisma(false, { phoneCall: { findUnique: findCall } }),
      events: { notify: vi.fn() } as Pick<ThreadEvents, "notify">,
      jobs: {} as JobPublisher,
      telephony,
      providerId: "emulator",
      publicOrigin: "https://rakazo.test",
      limits: { maxNumbers: 5, dailyCalls: 5, maxCallMinutes: 10 },
    });

    await expect(
      service.place(
        { id: "run-1", spaceId: "space-1", userId: "user-1", botId: "bot-1", threadId: "thread-1" },
        { to: "+15551234567", name: "Support", goal: "Ask hours", facts: [] },
        "effect-1",
        {},
      ),
    ).rejects.toBeInstanceOf(PhoneCallsDisabledError);
    expect(findCall).toHaveBeenCalledOnce();
    expect(buy).not.toHaveBeenCalled();
    expect(dial).not.toHaveBeenCalled();
  });

  it("replays an existing placed call after phone calls are disabled while refusing a new key", async () => {
    const telephony = new TelephonyEmulator();
    const buy = vi.spyOn(telephony, "buyNumber");
    const dial = vi.spyOn(telephony, "placeCall");
    const findSpace = vi.fn(async () => ({ organization: { allowPhoneCalls: false } }));
    const findCall = vi
      .fn()
      .mockResolvedValueOnce({ status: "completed" })
      .mockResolvedValueOnce(null);
    const service = new PhoneCallService({
      prisma: {
        space: { findUniqueOrThrow: findSpace },
        phoneCall: { findUnique: findCall },
      } as unknown as PrismaClient,
      events: { notify: vi.fn() } as Pick<ThreadEvents, "notify">,
      jobs: {} as JobPublisher,
      telephony,
      providerId: "emulator",
      publicOrigin: "https://rakazo.test",
      limits: { maxNumbers: 5, dailyCalls: 5, maxCallMinutes: 10 },
    });
    const run = {
      id: "run-1",
      spaceId: "space-1",
      userId: "user-1",
      botId: "bot-1",
      threadId: "thread-1",
    };
    const input = { to: "+15551234567", name: "Support", goal: "Ask hours", facts: [] };

    const replayed = await service.place(run, input, "effect-existing", {});
    expect(replayed).toMatchObject({ ok: true, status: "completed" });
    expect(findSpace).not.toHaveBeenCalled();

    await expect(service.place(run, input, "effect-new", {})).rejects.toBeInstanceOf(
      PhoneCallsDisabledError,
    );
    expect(findSpace).toHaveBeenCalledOnce();
    expect(buy).not.toHaveBeenCalled();
    expect(dial).not.toHaveBeenCalled();
  });

  it("refuses preparePlaceCall before prompting approval when disabled", async () => {
    const telephony = new TelephonyEmulator();
    const needsLine = vi.fn(async () => true);
    const service = new PhoneCallService({
      prisma: policyPrisma(false, { phoneLine: { findUnique: needsLine } }),
      events: { notify: vi.fn() } as Pick<ThreadEvents, "notify">,
      jobs: {} as JobPublisher,
      telephony,
      providerId: "emulator",
      publicOrigin: "https://rakazo.test",
      limits: { maxNumbers: 5, dailyCalls: 5, maxCallMinutes: 10 },
    });
    const ctx = {
      deps: { prisma: policyPrisma(false), phoneCalls: service },
      run: { spaceId: "space-1", userId: "user-1" },
    } as unknown as RunContext;

    await expect(
      preparePlaceCall(ctx, {
        to: "+15551234567",
        name: "Support",
        goal: "Ask hours",
      }),
    ).rejects.toBeInstanceOf(PhoneCallsDisabledError);
    expect(needsLine).not.toHaveBeenCalled();
  });

  it("hides calling tools while keeping read_phone_call available when disabled", async () => {
    const telephony = new TelephonyEmulator();
    const service = new PhoneCallService({
      prisma: policyPrisma(false),
      events: { notify: vi.fn() } as Pick<ThreadEvents, "notify">,
      jobs: {} as JobPublisher,
      telephony,
      providerId: "emulator",
      publicOrigin: "https://rakazo.test",
      limits: { maxNumbers: 5, dailyCalls: 5, maxCallMinutes: 10 },
    });
    const run = { userId: "owner-1", spaceId: "space-1", trigger: "user_message" };
    const parts = {
      records: {
        bot: { userId: "owner-1" },
        conversationThread: { groupId: null, externalConversationId: null },
        nonOwnerChatRun: false,
        privateMemberUserId: null,
      },
      capabilities: { ownerStartedRun: true, voiceCall: false },
    };
    const voicePrisma = {
      userVoiceCredential: { findFirst: vi.fn(async () => ({ id: "v1" })) },
      organizationModelConnection: { findMany: vi.fn(async () => []) },
      userModelPreference: { findMany: vi.fn(async () => []) },
      userModelCredential: { findMany: vi.fn(async () => []) },
    };

    const disabled = await phoneCallToolAccess(
      {
        phoneCalls: service,
        phoneCallsEnabled: true,
        prisma: policyPrisma(false, voicePrisma),
      },
      run,
      parts,
    );
    expect(disabled).toEqual({
      phoneCallsEnabled: false,
      readPhoneCallsEnabled: true,
      placeCallsEnabled: false,
    });
  });

  it("re-checks allowPhoneCalls under the organization lock after line provisioning", async () => {
    const telephony = new TelephonyEmulator();
    const dial = vi.spyOn(telephony, "placeCall");
    const createCall = vi.fn();
    const tx = {
      $executeRaw: vi.fn(async () => 0),
      $queryRaw: vi.fn(async () => []),
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      organization: { findUniqueOrThrow: vi.fn(async () => ({ allowPhoneCalls: false })) },
      phoneCall: {
        findUnique: vi.fn(async () => null),
        count: vi.fn(async () => 0),
        create: createCall,
      },
    };
    const prisma = {
      space: {
        findUniqueOrThrow: vi.fn(async () => ({ organization: { allowPhoneCalls: true } })),
      },
      phoneCall: {
        findUnique: vi.fn(async () => null),
        count: vi.fn(async () => 0),
      },
      phoneLine: {
        findUnique: vi.fn(async () => ({ id: "line-1", number: "+15550000001" })),
      },
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    } as unknown as PrismaClient;
    const service = new PhoneCallService({
      prisma,
      events: { notify: vi.fn() } as Pick<ThreadEvents, "notify">,
      jobs: {} as JobPublisher,
      telephony,
      providerId: "emulator",
      publicOrigin: "https://rakazo.test",
      limits: { maxNumbers: 5, dailyCalls: 5, maxCallMinutes: 10 },
    });

    await expect(
      service.place(
        { id: "run-1", spaceId: "space-1", userId: "user-1", botId: "bot-1", threadId: "thread-1" },
        { to: "+15551234567", name: "Support", goal: "Ask hours", facts: [] },
        "effect-race",
        {},
      ),
    ).rejects.toBeInstanceOf(PhoneCallsDisabledError);
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(createCall).not.toHaveBeenCalled();
    expect(dial).not.toHaveBeenCalled();
  });

  it("releases a newly bought phone number if calls are disabled before saving the line", async () => {
    const telephony = new TelephonyEmulator();
    const buy = vi
      .spyOn(telephony, "buyNumber")
      .mockResolvedValue({ externalId: "num-1", number: "+15550000009" });
    const release = vi.spyOn(telephony, "releaseNumber").mockResolvedValue(undefined);
    const createLine = vi.fn();
    const findLine = vi.fn(async () => null);
    const tx = {
      $queryRaw: vi.fn(async () => []),
      space: { findUniqueOrThrow: vi.fn(async () => ({ organizationId: "org-1" })) },
      organization: { findUniqueOrThrow: vi.fn(async () => ({ allowPhoneCalls: false })) },
      phoneLine: { create: createLine },
    };
    const prisma = {
      phoneLine: { findUnique: findLine, count: vi.fn(async () => 0) },
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    } as unknown as PrismaClient;

    await expect(
      acquirePhoneLine(
        {
          prisma,
          telephony,
          providerId: "emulator",
          limits: { maxNumbers: 5 },
          inboundUrl: "https://rakazo.test/api/phone-calls/inbound",
        },
        { spaceId: "space-1", userId: "user-1" },
      ),
    ).rejects.toBeInstanceOf(PhoneCallsDisabledError);
    expect(buy).toHaveBeenCalledOnce();
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(createLine).not.toHaveBeenCalled();
    expect(findLine).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith("num-1", expect.anything());
  });
});
