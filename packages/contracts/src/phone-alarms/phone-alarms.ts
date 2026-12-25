import * as z from "zod";

const label = z.string().trim().min(1).max(100);
const hour = z.number().int().min(0).max(23);
const minute = z.number().int().min(0).max(59);
/** Android's Clock app takes at most a day. */
const seconds = z.number().int().min(1).max(86_400);

/** Written as the approval card shows them; the phone gets hour and minute, or seconds. */
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Write time as 24-hour HH:MM.");
const duration = {
  hours: z.number().int().min(1).max(24).optional(),
  minutes: z.number().int().min(1).max(1_440).optional(),
  seconds: seconds.optional(),
};

export function timerSeconds(input: { hours?: number; minutes?: number; seconds?: number }) {
  return (input.hours ?? 0) * 3_600 + (input.minutes ?? 0) * 60 + (input.seconds ?? 0);
}

export const PhoneAlarmActions = {
  /** `date` is the day the owner approves; the phone sets nothing if it would ring on another. */
  set_alarm: z.strictObject({ date: z.iso.date("Write date as YYYY-MM-DD."), time, label }),
  start_timer: z
    .strictObject({ ...duration, label })
    .refine((input) => seconds.safeParse(timerSeconds(input)).success, {
      error: "A timer needs hours, minutes or seconds, 24 hours at most in total.",
    }),
  list_alarms: z.strictObject({}),
  /** `alarm` is what the approval card shows in place of the id. */
  cancel_alarm: z.strictObject({ id: z.uuid(), alarm: label }),
};

export const PhoneAlarmOperation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("set_alarm"), input: PhoneAlarmActions.set_alarm }),
  z.strictObject({ action: z.literal("start_timer"), input: PhoneAlarmActions.start_timer }),
  z.strictObject({ action: z.literal("list_alarms"), input: PhoneAlarmActions.list_alarms }),
  z.strictObject({ action: z.literal("cancel_alarm"), input: PhoneAlarmActions.cancel_alarm }),
]);
export type PhoneAlarmOperation = z.infer<typeof PhoneAlarmOperation>;

/** An iPhone gives the alarm's id. Android's Clock app takes the request but never confirms it. */
const saved = z.union([z.object({ id: z.uuid() }), z.object({ checkClockApp: z.literal(true) })]);

export const PhoneAlarmResults = {
  set_alarm: saved,
  start_timer: saved,
  list_alarms: z.object({
    alarms: z
      .array(
        z.union([z.object({ id: z.uuid(), hour, minute }), z.object({ id: z.uuid(), seconds })]),
      )
      .max(200),
  }),
  cancel_alarm: z.object({ id: z.uuid() }),
};
