import * as z from "zod";

export const CHECK_IN_FREQUENCIES = ["daily", "every_3_days", "weekly"] as const;
export const CheckInFrequencySchema = z.enum(CHECK_IN_FREQUENCIES);
export type CheckInFrequency = z.infer<typeof CheckInFrequencySchema>;

export const CHECK_IN_TONES = ["default", "brief", "warm", "formal"] as const;
export const CheckInToneSchema = z.enum(CHECK_IN_TONES);
export type CheckInTone = z.infer<typeof CheckInToneSchema>;

export const CHECK_IN_TOPICS_MAX_LENGTH = 500;
export const CheckInTopicsSchema = z.string().trim().max(CHECK_IN_TOPICS_MAX_LENGTH);

export const CHECK_IN_INTERVAL_DAYS = {
  daily: 1,
  every_3_days: 3,
  weekly: 7,
} as const satisfies Record<CheckInFrequency, number>;

export function checkInFrequencyOf(value: string | null | undefined): CheckInFrequency {
  const parsed = CheckInFrequencySchema.safeParse(value);
  return parsed.success ? parsed.data : "daily";
}

export function checkInToneOf(value: string | null | undefined): CheckInTone {
  const parsed = CheckInToneSchema.safeParse(value);
  return parsed.success ? parsed.data : "default";
}

export const CHECK_IN_FIELDS = [
  "checkInFrequency",
  "checkInTone",
  "checkInRaise",
  "checkInSkip",
] as const;

export function checkInSettingsOf(bot: {
  checkInFrequency?: string | null;
  checkInTone?: string | null;
  checkInRaise?: string | null;
  checkInSkip?: string | null;
}) {
  return {
    checkInFrequency: checkInFrequencyOf(bot.checkInFrequency),
    checkInTone: checkInToneOf(bot.checkInTone),
    checkInRaise: bot.checkInRaise ?? "",
    checkInSkip: bot.checkInSkip ?? "",
  };
}
