import { z } from "zod";
import type { BackgroundJob, BackgroundJobPayloads } from "../background-jobs.js";

export const phoneCallJobSchemas = {
  "phone_call.recover": z.object({ callId: z.uuid() }),
  "phone_call.takeover": z.object({
    callId: z.uuid(),
    ring: z.string().min(1),
    externalId: z.string().min(1),
  }),
  "phone_call.hangup": z.object({ callId: z.uuid() }),
  "phone_call.wake": z.object({ callId: z.uuid(), threadId: z.string().min(1) }),
};

export function phoneCallRecoverJobKey(callId: string): string {
  return `phone_call.recover:${callId}`;
}

/** Recovers a phone call once its lease would have lapsed without renewal. */
export function phoneCallRecoverJob(callId: string, availableAt: Date): BackgroundJob {
  return {
    name: "phone_call.recover",
    payload: { callId },
    availableAt,
    replaceKey: phoneCallRecoverJobKey(callId),
  };
}

/** Watches a takeover from the moment the user's phone rings until the AI is back or the call ends. */
export function phoneCallTakeoverJob(
  payload: BackgroundJobPayloads["phone_call.takeover"],
  availableAt: Date,
): BackgroundJob {
  return {
    name: "phone_call.takeover",
    payload,
    availableAt,
    replaceKey: `phone_call.takeover:${payload.callId}`,
  };
}

export function phoneCallHangupJobKey(callId: string): string {
  return `phone_call.hangup:${callId}`;
}

export function phoneCallHangupJob(callId: string, availableAt: Date): BackgroundJob {
  return {
    name: "phone_call.hangup",
    payload: { callId },
    availableAt,
    replaceKey: phoneCallHangupJobKey(callId),
  };
}

export function phoneCallWakeJobKey(callId: string): string {
  return `phone_call.wake:${callId}`;
}

export function phoneCallWakeJob(
  callId: string,
  threadId: string,
  availableAt: Date,
): BackgroundJob {
  return {
    name: "phone_call.wake",
    payload: { callId, threadId },
    availableAt,
    replaceKey: phoneCallWakeJobKey(callId),
  };
}
