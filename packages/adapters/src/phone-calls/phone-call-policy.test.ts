import type { JobPublisher } from "@rakazo/adapter-kit";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { TelephonyEmulator } from "../providers/telephony/emulator/telephony-emulator.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { preparePlaceCall } from "../runs/tools/run-tools-phone-calls.js";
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
    const findCall = vi.fn();
    const service = new PhoneCallService({
      prisma: policyPrisma(false, { phoneCall: { findUnique: findCall } }),
      events: { notify: vi.fn() } as Pick<ThreadEvents, "notify">,
      jobs: {} as JobPublisher,
      telephony,
      providerId: "emulator",
      publicOrigin: "https://rakazo.test",
      limits: { maxNumbers: 5, dailyCalls: 5, maxCallMinutes: 10 },
    });

    const result = await service.place(
      { id: "run-1", spaceId: "space-1", userId: "user-1", botId: "bot-1", threadId: "thread-1" },
      { to: "+15551234567", name: "Support", goal: "Ask hours", facts: [] },
      "effect-1",
      {},
    );

    expect(result).toEqual({ error: "Phone calls are turned off by your organization admin." });
    expect(buy).not.toHaveBeenCalled();
    expect(dial).not.toHaveBeenCalled();
    expect(findCall).not.toHaveBeenCalled();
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

    const prepared = await preparePlaceCall(ctx, {
      to: "+15551234567",
      name: "Support",
      goal: "Ask hours",
    });

    expect(prepared).toMatchObject({
      error: "Phone calls are turned off by your organization admin.",
    });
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
});
