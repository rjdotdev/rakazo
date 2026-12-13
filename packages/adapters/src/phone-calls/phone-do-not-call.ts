import type { PhoneDoNotCallEntry, PhoneDoNotCallSource } from "@rakazo/contracts";
import {
  PHONE_DNC_MAX_LABEL_CHARS,
  PHONE_DNC_MAX_LIST,
  PHONE_DNC_MAX_REASON_CHARS,
} from "@rakazo/contracts";
import { ClientError, callableNumber, displayPhoneNumber, sliceWellFormed } from "@rakazo/core";
import type { PrismaClient, ThreadEvents } from "@rakazo/db";
import { accountPreferencesChangesScope, runAsSystem } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";

type AddDoNotCallInput = {
  userId: string;
  number: string;
  label?: string | null;
  source: PhoneDoNotCallSource;
  reason?: string | null;
  callId?: string | null;
};

type DoNotCallClient = Pick<PrismaClient, "phoneDoNotCall">;
type PreferencesSignal = Partial<Pick<ThreadEvents, "publishSpaceChange">>;

function toEntry(row: {
  id: string;
  number: string;
  label: string | null;
  source: string;
  reason: string | null;
  callId: string | null;
  createdAt: Date;
}): PhoneDoNotCallEntry {
  return {
    id: row.id,
    number: row.number,
    label: row.label,
    source: row.source === "callee_opt_out" ? "callee_opt_out" : "manual",
    reason: row.reason,
    callId: row.callId,
    createdAt: row.createdAt.toISOString(),
  };
}

function cleanOptionalText(value: string | null | undefined, maxChars: number): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return sliceWellFormed(trimmed, maxChars);
}

/** Normalizes a phone number for the Do Not Call list, throwing a ClientError if invalid. */
export function normalizeDoNotCallNumber(input: string): string {
  const canonical = callableNumber(input);
  if ("error" in canonical) throw new ClientError("BAD_REQUEST", canonical.error);
  return canonical.number;
}

/** Looks up one canonical E.164 number on a user's Do Not Call list. */
export async function findDoNotCall(
  client: DoNotCallClient,
  userId: string,
  canonicalNumber: string,
): Promise<{
  id: string;
  number: string;
  label: string | null;
  source: PhoneDoNotCallSource;
  reason: string | null;
} | null> {
  const row = await client.phoneDoNotCall.findUnique({
    where: { userId_number: { userId, number: canonicalNumber } },
    select: { id: true, number: true, label: true, source: true, reason: true },
  });
  if (!row) return null;
  return {
    ...row,
    source: row.source === "callee_opt_out" ? "callee_opt_out" : "manual",
  };
}

/** Human- and model-readable refusal when an outbound call targets a Do Not Call number. */
export function doNotCallRefusalMessage(entry: {
  number: string;
  source: PhoneDoNotCallSource;
}): string {
  const shown = displayPhoneNumber(entry.number);
  if (entry.source === "callee_opt_out") {
    return `${shown} is on the Do Not Call list because that person asked not to be called. Tell the user that person asked not to be called and do not retry.`;
  }
  return `${shown} is on the Do Not Call list and cannot be called. Tell the user that number is on the Do Not Call list and do not retry.`;
}

/** Lists a user's Do Not Call entries, newest first, bounded to PHONE_DNC_MAX_LIST. */
export async function listDoNotCall(
  prisma: PrismaClient,
  userId: string,
): Promise<PhoneDoNotCallEntry[]> {
  const rows = await runAsSystem("list a user's do-not-call numbers", () =>
    prisma.phoneDoNotCall.findMany({
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: PHONE_DNC_MAX_LIST,
      select: {
        id: true,
        number: true,
        label: true,
        source: true,
        reason: true,
        callId: true,
        createdAt: true,
      },
    }),
  );
  return rows.map(toEntry);
}

/**
 * Adds a normalized phone number to a user's Do Not Call list (idempotent). Re-adding updates
 * optional metadata when supplied and preserves callee_opt_out once recorded.
 */
export async function addDoNotCall(
  prisma: PrismaClient,
  input: AddDoNotCallInput,
  events?: PreferencesSignal,
): Promise<PhoneDoNotCallEntry> {
  const number = normalizeDoNotCallNumber(input.number);
  const label = cleanOptionalText(input.label, PHONE_DNC_MAX_LABEL_CHARS);
  const reason = cleanOptionalText(input.reason, PHONE_DNC_MAX_REASON_CHARS);
  const callId = input.callId ?? undefined;

  const saved = await runAsSystem("add a do-not-call number", async () => {
    const existing = await prisma.phoneDoNotCall.findUnique({
      where: { userId_number: { userId: input.userId, number } },
      select: { id: true, source: true },
    });
    if (!existing && input.source === "manual") {
      const count = await prisma.phoneDoNotCall.count({ where: { userId: input.userId } });
      if (count >= PHONE_DNC_MAX_LIST) {
        throw new ClientError(
          "BAD_REQUEST",
          `You can keep at most ${PHONE_DNC_MAX_LIST} numbers on your Do Not Call list.`,
        );
      }
    }
    return prisma.phoneDoNotCall.upsert({
      where: { userId_number: { userId: input.userId, number } },
      create: {
        userId: input.userId,
        number,
        label: label ?? null,
        source: input.source,
        reason: reason ?? null,
        callId: callId ?? null,
      },
      update: {
        ...(label !== undefined ? { label } : {}),
        ...(reason !== undefined ? { reason } : {}),
        ...(callId !== undefined ? { callId } : {}),
        ...(input.source === "callee_opt_out" ? { source: "callee_opt_out" } : {}),
      },
      select: {
        id: true,
        number: true,
        label: true,
        source: true,
        reason: true,
        callId: true,
        createdAt: true,
      },
    });
  });

  if (events?.publishSpaceChange) {
    await bestEffort(
      "signal a do-not-call list change",
      events.publishSpaceChange(accountPreferencesChangesScope(input.userId), "preferences"),
    );
  }
  return toEntry(saved);
}

/** Removes a normalized phone number from a user's Do Not Call list (idempotent). */
export async function removeDoNotCall(
  prisma: PrismaClient,
  userId: string,
  rawNumber: string,
  events?: PreferencesSignal,
): Promise<{ removed: boolean }> {
  const number = normalizeDoNotCallNumber(rawNumber);
  const result = await runAsSystem("remove a do-not-call number", () =>
    prisma.phoneDoNotCall.deleteMany({ where: { userId, number } }),
  );
  if (result.count > 0 && events?.publishSpaceChange) {
    await bestEffort(
      "signal a do-not-call list change",
      events.publishSpaceChange(accountPreferencesChangesScope(userId), "preferences"),
    );
  }
  return { removed: result.count > 0 };
}
