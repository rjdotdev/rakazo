import * as z from "zod";
import { Id } from "../ids.js";

/** The ranges a shared bot's analytics can cover, in days back from now. */
export const BOT_ANALYTICS_RANGES = [7, 30, 90] as const;

export const BotAnalyticsInput = z.object({
  botId: Id,
  days: z.literal(BOT_ANALYTICS_RANGES).default(30),
});
export type BotAnalyticsInput = z.input<typeof BotAnalyticsInput>;

/** Null when nobody but the bot's owner can use it, so there is nothing to show. */
export const BotAnalyticsSchema = z
  .object({
    /** People who sent the bot at least one message in the range. */
    uniqueUsers: z.number().int().nonnegative(),
    /** Those of them whose first message to the bot still kept falls in the range. */
    newUsers: z.number().int().nonnegative(),
  })
  .nullable();
export type BotAnalytics = z.infer<typeof BotAnalyticsSchema>;
