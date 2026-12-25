import { randomBytes, randomUUID } from "node:crypto";
import type { BackgroundJobPayloads, PhoneJoinReply, PhoneJoinStep } from "@rakazo/adapter-kit";
import { phoneCallRecoverJobKey, phoneCallTakeoverJob } from "@rakazo/adapter-kit";
import { PHONE_CALL_MAX_RINGS } from "@rakazo/contracts";
import { ClientError, callableNumber, errorStatus } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { runAsSystem, THREAD_LOCK_TRANSACTION_OPTIONS } from "@rakazo/db";
import { bestEffort, getLogger } from "@rakazo/logging";
import { USER_JOINED_NOTE, USER_MISSED_NOTE } from "./call-agent.prompt.js";
import type { PhoneCallBlock } from "./phone-call-cards.js";
import { appendPhoneCallLines, changePhoneCallCard } from "./phone-call-cards.js";
import { hashToken } from "./phone-call-identity.js";
import {
  hangUpProviderCall,
  phoneCallRecoverAt,
  renewPhoneCallRecovery,
  TAKEN_OVER,
} from "./phone-call-recovery.js";
import type { PhoneCallActor, PhoneCallService } from "./phone-call-service.js";
import { NO_PENDING_HANGUP, PHONE_CALL_ROUTES } from "./phone-call-service.js";
import { takeoverLine } from "./phone-call-takeover-lines.js";

const NOT_NOW = "This call cannot be taken over right now. Try again in a moment.";
/** Longer than any ring: the introduction, 30 seconds of ringing and the prompt to press a key. */
const RING_MS = 90_000;

/** Where the provider reports each step of a ring. It signs the whole URL, so it can be trusted. */
export function phoneTakeoverUrl({ deps }: PhoneCallService, callId: string, ring: string): string {
  const url = new URL(PHONE_CALL_ROUTES.takeOver, deps.publicOrigin);
  url.searchParams.set("call", callId);
  url.searchParams.set("ring", ring);
  return url.href;
}

/** The user takes over a call from its card: their phone rings and the call agent leaves. */
export async function takeOverPhoneCall(
  service: PhoneCallService,
  actor: PhoneCallActor,
  callId: string,
  phone: string,
): Promise<void> {
  const to = callableNumber(phone);
  if ("error" in to) throw new ClientError("BAD_REQUEST", to.error);
  const call = await findOwnCall(service, actor, callId);
  const { status, streamTokenHash, externalId, line } = call;
  if ((status !== "connected" && status !== "on_hold") || !externalId || !line)
    throw new ClientError("CONFLICT", NOT_NOW);
  const { jobs } = service.deps;
  // Names this ring and the status to go back to. It fills `streamTokenHash` until the ring ends,
  // so no media stream opens meanwhile and the steps of an earlier ring no longer match.
  const ring = `${status}:${randomUUID()}`;
  const started = await change(service, call, {
    // Matching what was just read lets only one of two taps ring the phone. A process moving the
    // AI's audio to a new stream would replace the ring, so that finishes first.
    from: {
      status,
      streamTokenHash,
      OR: [{ handoverUntil: null }, { handoverUntil: { lte: new Date() } }],
    },
    data: { status: "ringing_user", streamTokenHash: ring },
    card: countRing,
    alongside: async (tx, shown) => {
      // Rings are counted on the card, so none starts once clearing the chat removed it.
      if (!shown) throw new ClientError("CONFLICT", NOT_NOW);
      await jobs.cancelIn(tx, phoneCallRecoverJobKey(callId));
      const watch = { callId, ring, externalId };
      await jobs.enqueueIn(tx, phoneCallTakeoverJob(watch, new Date(Date.now() + RING_MS)));
    },
  });
  if (!started) throw new ClientError("CONFLICT", NOT_NOW);
  try {
    await service.telephony.ringUser(
      externalId,
      {
        from: line.number,
        to: to.number,
        introduction: takeoverLine("hold", farLanguage(call)),
        stepUrl: phoneTakeoverUrl(service, callId, ring),
      },
      AbortSignal.timeout(15_000),
    );
  } catch (error) {
    getLogger().warn("phone_call.takeover_failed", { callId, error });
    // Without a clear refusal the phone may be ringing: its steps or the takeover job settle it.
    if ((errorStatus(error) ?? 500) >= 500) return;
    const back = await change(service, call, {
      from: { status: "ringing_user", streamTokenHash: ring },
      data: { status, streamTokenHash },
      card: ({ takeoverRings = 1 }) => ({
        status,
        takeover: undefined,
        takeoverRings: takeoverRings - 1,
      }),
    });
    await renewPhoneCallRecovery(service.deps, callId);
    throw new ClientError(
      "CONFLICT",
      back
        ? "Your phone could not be called. The AI is still on the call. Try again."
        : "The call has ended.",
    );
  }
}

function countRing({ takeoverRings = 0 }: PhoneCallBlock): Partial<PhoneCallBlock> {
  if (takeoverRings >= PHONE_CALL_MAX_RINGS)
    throw new ClientError(
      "CONFLICT",
      "Your phone was already called three times. The AI is still on the call.",
    );
  return { takeover: "ringing", takeoverRings: takeoverRings + 1 };
}

/** The user stops their phone from ringing, for example because they gave a wrong number. */
export async function stopRingingUser(
  service: PhoneCallService,
  actor: PhoneCallActor,
  callId: string,
): Promise<void> {
  const { externalId, streamTokenHash: ring } = await findOwnCall(service, actor, callId);
  if (!externalId || !(await endRing(service, { callId, ring, externalId })))
    throw new ClientError("CONFLICT", "Your phone is not ringing.");
}

/** Answers the provider at each step of ringing the user. */
export async function phoneTakeoverStep(
  service: PhoneCallService,
  callId: string,
  step: PhoneJoinStep,
  ring: string,
): Promise<PhoneJoinReply> {
  const call = await findCall(service, { id: callId, streamTokenHash: ring });
  if (!call) return "hang_up";
  if (step === "answered")
    return call.status === "ringing_user"
      ? { ask: takeoverLine("join", call.user.locale) }
      : "hang_up";
  if (step === "accepted") {
    const joined = await change(service, call, {
      from: { status: { in: TAKEN_OVER }, streamTokenHash: ring },
      data: { status: "with_user" },
      card: () => ({ takeover: "joined" }),
      note: USER_JOINED_NOTE,
    });
    return joined ? "join" : "hang_up";
  }
  // Only a key press joins them. The provider reports voicemail as an answered call too.
  const token = randomBytes(32).toString("base64url");
  const status = ring.startsWith("on_hold:") ? "on_hold" : "connected";
  const resumed = await change(service, call, {
    from: { status: "ringing_user", streamTokenHash: ring },
    data: { status, streamTokenHash: hashToken(token) },
    card: () => ({ status, takeover: "missed" }),
    note: USER_MISSED_NOTE,
  });
  if (!resumed) return "hang_up";
  // The recover job must not redirect the call before the new stream starts.
  await renewPhoneCallRecovery(service.deps, callId);
  return {
    say: takeoverLine("back", farLanguage(call)),
    url: service.streamUrl(),
    parameters: { callId, token },
  };
}

/** Ends an open ring as missed and points the call at the AI. False when it was not open. */
async function endRing(
  service: PhoneCallService,
  { callId, ring, externalId }: BackgroundJobPayloads["phone_call.takeover"],
): Promise<boolean> {
  const reply = await phoneTakeoverStep(service, callId, "finished", ring);
  if (typeof reply === "string" || !("url" in reply)) return false;
  await service.telephony.redirectCall(externalId, reply, AbortSignal.timeout(15_000));
  return true;
}

/**
 * Stands in for the recover job while no process holds the call's audio: ends a ring nobody
 * reported on, then watches the call for as long as the user is on it.
 */
export async function watchPhoneTakeover(
  service: PhoneCallService,
  watch: BackgroundJobPayloads["phone_call.takeover"],
): Promise<void> {
  const { callId, ring, externalId } = watch;
  const call = await findCall(service, { id: callId });
  // Deleted with its bot, thread, user or Space.
  if (!call) return hangUpProviderCall(service.telephony, externalId);
  if (call.streamTokenHash !== ring || call.status === "ended") return;
  // Settles a call the provider already ended.
  await service.recover(callId);
  if (!(await endRing(service, watch)))
    await service.deps.jobs.enqueue(phoneCallTakeoverJob(watch, phoneCallRecoverAt()));
}

type TakeoverCall = NonNullable<Awaited<ReturnType<typeof findCall>>>;

function findCall({ deps }: PhoneCallService, where: Prisma.PhoneCallWhereInput) {
  return runAsSystem("find a call to take over", () =>
    deps.prisma.phoneCall.findFirst({
      where,
      select: {
        id: true,
        threadId: true,
        status: true,
        streamTokenHash: true,
        externalId: true,
        connectedAt: true,
        language: true,
        line: { select: { number: true } },
        user: { select: { locale: true } },
      },
    }),
  );
}

async function findOwnCall(
  service: PhoneCallService,
  { userId, spaceId }: PhoneCallActor,
  id: string,
): Promise<TakeoverCall> {
  const call = await findCall(service, { id, userId, spaceId });
  if (!call) throw new ClientError("NOT_FOUND", "That call was not found.");
  return call;
}

/** A call stores a language only when it is not the user's own. */
function farLanguage({ language, user }: TakeoverCall): string | null {
  return language ?? user.locale;
}

/** Moves the call and its card together. Returns false when the call no longer matched `from`. */
async function change(
  { deps }: PhoneCallService,
  call: TakeoverCall,
  {
    from,
    data,
    card,
    note,
    alongside,
  }: {
    from: Prisma.PhoneCallWhereInput;
    data: Prisma.PhoneCallUpdateManyMutationInput;
    card: (block: PhoneCallBlock) => Partial<PhoneCallBlock>;
    note?: string;
    /** More writes of the same transaction; `shown` is false once the card is gone. */
    alongside?: (tx: Prisma.TransactionClient, shown: boolean) => Promise<unknown>;
  },
): Promise<boolean> {
  const changed = await runAsSystem("change who is on a phone call", () =>
    deps.prisma.$transaction(async (tx) => {
      // Thread before call, as finishing a call takes them.
      await tx.$queryRaw`SELECT id FROM threads WHERE id = ${call.threadId} FOR UPDATE`;
      const moved = await tx.phoneCall.updateMany({
        where: { id: call.id, ...from, ...NO_PENDING_HANGUP },
        data,
      });
      if (!moved.count) return false as const;
      const atMs = call.connectedAt ? Math.max(0, Date.now() - call.connectedAt.getTime()) : 0;
      const { length } = await appendPhoneCallLines(
        tx,
        call.id,
        note ? [{ speaker: "note", text: note, atMs }] : [],
        "user",
      );
      const shown = await changePhoneCallCard(tx, call, (block) => ({
        ...block,
        status: "connected",
        ...card(block),
        lines: Math.max(block.lines, length),
      }));
      await alongside?.(tx, shown !== null);
      return shown;
    }, THREAD_LOCK_TRANSACTION_OPTIONS),
  );
  if (changed)
    void bestEffort(
      "notify a phone call card change",
      deps.events.notify(call.threadId, changed.seq),
    );
  return changed !== false;
}
