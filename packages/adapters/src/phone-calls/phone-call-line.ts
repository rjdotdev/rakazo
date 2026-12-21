import type { TelephonyProvider } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import {
  assertOrganizationAllowsPhoneCallsLocked,
  PhoneCallsDisabledError,
  runAsSystem,
} from "@rakazo/db";
import { getLogger } from "@rakazo/logging";

/** The user's line, bought on their first call. */
export async function acquirePhoneLine(
  deps: {
    prisma: PrismaClient;
    telephony: TelephonyProvider;
    providerId: string;
    limits: { maxNumbers: number };
    inboundUrl: string;
  },
  run: { spaceId: string; userId: string },
): Promise<{ id: string; number: string } | { error: string }> {
  const where = { userId_provider: { userId: run.userId, provider: deps.providerId } };
  const existing = await runAsSystem("find a user's phone line", () =>
    deps.prisma.phoneLine.findUnique({ where, select: { id: true, number: true } }),
  );
  if (existing) return existing;
  const lines = await runAsSystem("count the deployment's phone lines", () =>
    deps.prisma.phoneLine.count({ where: { provider: deps.providerId } }),
  );
  if (lines >= deps.limits.maxNumbers) {
    return { error: "This deployment has no phone numbers left to give out." };
  }
  const bought = await deps.telephony
    .buyNumber({ voiceUrl: deps.inboundUrl }, AbortSignal.timeout(30_000))
    .catch((error: unknown) => {
      getLogger().warn("phone_call.buy_number_failed", { error });
      return undefined;
    });
  if (!bought) return { error: "A phone number could not be set up. Try again later." };
  try {
    return await runAsSystem("record a user's phone line", () =>
      deps.prisma.$transaction(async (tx) => {
        await assertOrganizationAllowsPhoneCallsLocked(tx, run.spaceId);
        return tx.phoneLine.create({
          data: {
            spaceId: run.spaceId,
            userId: run.userId,
            provider: deps.providerId,
            externalId: bought.externalId,
            number: bought.number,
          },
          select: { id: true, number: true },
        });
      }),
    );
  } catch (error) {
    // Another call bought one first, or calls were disabled meanwhile: give this number back.
    const raced =
      error instanceof PhoneCallsDisabledError
        ? null
        : await runAsSystem("find a user's phone line", () =>
            deps.prisma.phoneLine.findUnique({ where, select: { id: true, number: true } }),
          );
    await deps.telephony
      .releaseNumber(bought.externalId, AbortSignal.timeout(30_000))
      .catch((releaseError: unknown) =>
        getLogger().error("phone_call.release_failed", { error: releaseError }),
      );
    if (raced) return raced;
    throw error;
  }
}
