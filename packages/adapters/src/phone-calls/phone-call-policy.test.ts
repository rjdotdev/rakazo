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

const CALL_RUN = {
  id: "run-1",
  spaceId: "space-1",
  userId: "user-1",
  botId: "bot-1",
  threadId: "thread-1",
};
const CALL_INPUT = { to: "+15551234567", name: "Support", goal: "Ask hours", facts: [] };

function policyPrisma(allowPhoneCalls: boolean, overrides: Record<string, unknown> = {}) {
  return {
    space: { findUniqueOrThrow: vi.fn(async () => ({ organization: { allowPhoneCalls } })) },
    ...overrides,
  } as unknown as PrismaClient;
}

function createService(prisma: PrismaClient, telephony = new TelephonyEmulator()) {
  return {
    telephony,
    service: new PhoneCallService({
      prisma,
      events: { notify: vi.fn() } as Pick<ThreadEvents, "notify">,
      jobs: {} as JobPublisher,
      telephony,
      providerId: "emulator",
      publicOrigin: "https://rakazo.test",
      limits: { maxNumbers: 5, dailyCalls: 5, maxCallMinutes: 10 },
    }),
  };
}

describe("organization allowPhoneCalls policy", () => {
  it("replays an existing placed call when disabled and refuses a new key without buying or dialing", async () => {
    const findSpace = vi.fn(async () => ({ organization: { allowPhoneCalls: false } }));
    const findCall = vi
      .fn()
      .mockResolvedValueOnce({ status: "completed" })
      .mockResolvedValueOnce(null);
    const { service, telephony } = createService({
      space: { findUniqueOrThrow: findSpace },
      phoneCall: { findUnique: findCall },
    } as unknown as PrismaClient);
    const buy = vi.spyOn(telephony, "buyNumber");
    const dial = vi.spyOn(telephony, "placeCall");

    const replayed = await service.place(CALL_RUN, CALL_INPUT, "effect-existing", {});
    expect(replayed).toMatchObject({ ok: true, status: "completed" });
    expect(findSpace).not.toHaveBeenCalled();

    await expect(service.place(CALL_RUN, CALL_INPUT, "effect-new", {})).rejects.toBeInstanceOf(
      PhoneCallsDisabledError,
    );
    expect(findCall).toHaveBeenCalledTimes(2);
    expect(findSpace).toHaveBeenCalledOnce();
    expect(buy).not.toHaveBeenCalled();
    expect(dial).not.toHaveBeenCalled();
  });

  it("refuses preparePlaceCall before prompting approval when disabled", async () => {
    const needsLine = vi.fn(async () => true);
    const { service } = createService(
      policyPrisma(false, { phoneLine: { findUnique: needsLine } }),
    );
    const ctx = {
      deps: { prisma: policyPrisma(false), phoneCalls: service },
      run: { spaceId: "space-1", userId: "user-1" },
    } as unknown as RunContext;

    await expect(
      preparePlaceCall(ctx, { to: CALL_INPUT.to, name: CALL_INPUT.name, goal: CALL_INPUT.goal }),
    ).rejects.toBeInstanceOf(PhoneCallsDisabledError);
    expect(needsLine).not.toHaveBeenCalled();
  });

  it("hides calling tools while keeping read_phone_call available when disabled", async () => {
    const { service } = createService(policyPrisma(false));
    const voicePrisma = {
      userVoiceCredential: { findFirst: vi.fn(async () => ({ id: "v1" })) },
      organizationModelConnection: { findMany: vi.fn(async () => []) },
      userModelPreference: { findMany: vi.fn(async () => []) },
      userModelCredential: { findMany: vi.fn(async () => []) },
    };

    const disabled = await phoneCallToolAccess(
      { phoneCalls: service, phoneCallsEnabled: true, prisma: policyPrisma(false, voicePrisma) },
      { userId: "owner-1", spaceId: "space-1", trigger: "user_message" },
      {
        records: {
          bot: { userId: "owner-1" },
          conversationThread: { groupId: null, externalConversationId: null },
          nonOwnerChatRun: false,
          privateMemberUserId: null,
        },
        capabilities: { ownerStartedRun: true, voiceCall: false },
      },
    );
    expect(disabled).toEqual({
      phoneCallsEnabled: false,
      readPhoneCallsEnabled: true,
      placeCallsEnabled: false,
    });
  });

  it("re-checks allowPhoneCalls under the organization lock after line provisioning", async () => {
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
    const { service, telephony } = createService(
      policyPrisma(true, {
        phoneCall: { findUnique: vi.fn(async () => null), count: vi.fn(async () => 0) },
        phoneLine: { findUnique: vi.fn(async () => ({ id: "line-1", number: "+15550000001" })) },
        $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
      }),
    );
    const dial = vi.spyOn(telephony, "placeCall");

    await expect(service.place(CALL_RUN, CALL_INPUT, "effect-race", {})).rejects.toBeInstanceOf(
      PhoneCallsDisabledError,
    );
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
        CALL_RUN,
      ),
    ).rejects.toBeInstanceOf(PhoneCallsDisabledError);
    expect(buy).toHaveBeenCalledOnce();
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(createLine).not.toHaveBeenCalled();
    expect(findLine).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledWith("num-1", expect.anything());
  });
});
