import { oc } from "@orpc/contract";
import { z } from "zod";

/**
 * A phone call a bot places to a business for its user. Dialing until someone or something
 * answers, connected while the call agent talks or works a phone menu, on hold while it waits for
 * a person, ended once the line closes.
 */
export const PhoneCallStatus = z.enum(["dialing", "connected", "on_hold", "ended"]);
export type PhoneCallStatus = z.infer<typeof PhoneCallStatus>;

export const PhoneCallEndReason = z.enum([
  /** The call agent finished and hung up, or the other side did after it connected. */
  "completed",
  "no_answer",
  "busy",
  "failed",
  /** The user ended it from the card. */
  "ended_by_user",
  /** It reached the deployment's longest call. */
  "time_limit",
  /** The person on the call asked not to be called again; number added to Do Not Call list. */
  "do_not_call",
]);
export type PhoneCallEndReason = z.infer<typeof PhoneCallEndReason>;

/** A fact the user approved the call agent to say, such as a name or an order number. */
export const PhoneCallFact = z.object({
  label: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(200),
});
export type PhoneCallFact = z.infer<typeof PhoneCallFact>;

/**
 * One line of a call's transcript. `party` is whoever the call reached, so their words are
 * outside text; `user` is an instruction the owner sent during the call; `note` is the call
 * agent's own record of an action such as pressing keys.
 */
export const PhoneCallLine = z.object({
  speaker: z.enum(["agent", "party", "user", "note"]),
  text: z.string(),
  /** Milliseconds since the call connected, or since it was placed before it connected. */
  atMs: z.number().int().nonnegative(),
});
export type PhoneCallLine = z.infer<typeof PhoneCallLine>;

export const PhoneCallTranscript = z.object({
  callId: z.uuid(),
  status: PhoneCallStatus,
  lines: z.array(PhoneCallLine),
});
export type PhoneCallTranscript = z.infer<typeof PhoneCallTranscript>;

/** The most transcript lines a call keeps; later lines are dropped. */
export const PHONE_CALL_MAX_LINES = 600;

const call = z.object({ callId: z.uuid() });

export const PHONE_CALL_SAY_MAX_CHARS = 1000;

export const PHONE_DNC_MAX_LABEL_CHARS = 80;
export const PHONE_DNC_MAX_REASON_CHARS = 200;
export const PHONE_DNC_MAX_LIST = 500;

export const PhoneDoNotCallSource = z.enum(["manual", "callee_opt_out"]);
export type PhoneDoNotCallSource = z.infer<typeof PhoneDoNotCallSource>;

export const PhoneDoNotCallEntry = z.object({
  id: z.string(),
  /** Canonical E.164 phone number. */
  number: z.string(),
  label: z.string().nullable(),
  source: PhoneDoNotCallSource,
  reason: z.string().nullable(),
  callId: z.string().nullable(),
  createdAt: z.string(),
});
export type PhoneDoNotCallEntry = z.infer<typeof PhoneDoNotCallEntry>;

export const phoneCallsRpc = {
  phoneCalls: {
    /** The call's transcript so far; re-read when the card's `lines` count changes. */
    transcript: oc.input(call).output(PhoneCallTranscript),
    /** Hangs up a call that has not ended yet. */
    end: oc.input(call).output(z.void()),
    /** Tells the AI on a live call something, such as an answer to its question. */
    say: oc
      .input(call.extend({ text: z.string().trim().min(1).max(PHONE_CALL_SAY_MAX_CHARS) }))
      .output(z.void()),
    /** Numbers this user's bots must never call again, newest first. */
    doNotCallList: oc.input(z.object({}).optional()).output(z.array(PhoneDoNotCallEntry)),
    /** Adds a phone number to the user's Do Not Call list (idempotent). */
    doNotCallAdd: oc
      .input(
        z.object({
          number: z.string().trim().min(1).max(40),
          label: z.string().trim().max(PHONE_DNC_MAX_LABEL_CHARS).optional(),
          reason: z.string().trim().max(PHONE_DNC_MAX_REASON_CHARS).optional(),
        }),
      )
      .output(PhoneDoNotCallEntry),
    /** Removes a phone number from the user's Do Not Call list (idempotent). */
    doNotCallRemove: oc
      .input(z.object({ number: z.string().trim().min(1).max(40) }))
      .output(z.object({ removed: z.boolean() })),
  },
};
