import * as z from "zod";
import { Id } from "../ids.js";

export const BOT_ANALYTICS_DAYS = [7, 30, 90] as const;
const BotAnalyticsDaysSchema = z.union([z.literal(7), z.literal(30), z.literal(90)]);
export type BotAnalyticsDays = z.infer<typeof BotAnalyticsDaysSchema>;

export const BOT_MINUTES_SAVED_MAX = 480;

export const BotAnalyticsInput = z.object({ botId: Id, days: BotAnalyticsDaysSchema });

export const BotAnalyticsSchema = z.object({
  days: BotAnalyticsDaysSchema,
  activeUsers: z.number().int().min(0),
  newUsers: z.number().int().min(0),
  messages: z.number().int().min(0),
  completedRequests: z.number().int().min(0),
  minutesPerRequest: z.number().int().min(1).max(BOT_MINUTES_SAVED_MAX).nullable(),
});
export type BotAnalytics = z.infer<typeof BotAnalyticsSchema>;

export const SetBotMinutesSavedInput = z.object({
  botId: Id,
  minutes: z.number().int().min(1).max(BOT_MINUTES_SAVED_MAX).nullable(),
});

export function hoursSaved(completedRequests: number, minutesPerRequest: number | null) {
  if (minutesPerRequest === null) return null;
  return Math.round(((completedRequests * minutesPerRequest) / 60) * 10) / 10;
}
