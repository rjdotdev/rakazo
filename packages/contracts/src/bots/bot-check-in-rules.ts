import * as z from "zod";

/** How often a bot may start a check-in on its own, shortest first. */
export const CHECK_IN_FREQUENCIES = ["twice_daily", "daily", "every_3_days", "weekly"] as const;
const CheckInFrequencySchema = z.enum(CHECK_IN_FREQUENCIES);
export type CheckInFrequency = z.infer<typeof CheckInFrequencySchema>;

export const CHECK_IN_RULE_MAX_LENGTH = 500;
const CheckInRuleText = z.string().trim().max(CHECK_IN_RULE_MAX_LENGTH);

/**
 * Standing rules for the messages a bot starts on its own: what to raise, what to skip, how
 * often and in what tone. A one-time ask to check in later is a follow-up, never one of these.
 */
export const BotCheckInRulesSchema = z.object({
  raise: CheckInRuleText.default(""),
  skip: CheckInRuleText.default(""),
  frequency: CheckInFrequencySchema.default("daily"),
  tone: CheckInRuleText.default(""),
});
export type BotCheckInRules = z.infer<typeof BotCheckInRulesSchema>;

/** Rules that say nothing beyond the defaults are no rules, stored as null. */
export function normalizeCheckInRules(rules: BotCheckInRules): BotCheckInRules | null {
  return rules.raise || rules.skip || rules.tone || rules.frequency !== "daily" ? rules : null;
}
