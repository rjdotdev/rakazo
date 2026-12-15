import type { BotCheckInRules } from "@rakazo/contracts";
import { BotCheckInRulesSchema, normalizeCheckInRules } from "@rakazo/contracts";
import { Prisma } from "../database/client.js";
import { readJsonColumn } from "../database/json-column.js";

const StoredCheckInRules = BotCheckInRulesSchema.nullable();

/** A bot's check-in rules; a row in another shape reads as none, so check-ins keep their defaults. */
export function readCheckInRules(bot: {
  id: string;
  checkInRules?: unknown;
}): BotCheckInRules | null {
  return readJsonColumn(
    StoredCheckInRules,
    bot.checkInRules ?? null,
    { table: "bots", column: "checkInRules", id: bot.id },
    { fallback: null },
  );
}

/** The column value for rules being saved: rules that change nothing are stored as none. */
export function checkInRulesColumn(
  rules: BotCheckInRules | null,
): BotCheckInRules | typeof Prisma.DbNull {
  return (rules && normalizeCheckInRules(rules)) ?? Prisma.DbNull;
}

/** A filter that holds while a bot's stored check-in rules are still these. */
export function checkInRulesStill(
  rules: BotCheckInRules | null,
): Pick<Prisma.BotWhereInput, "checkInRules"> {
  const stored = rules && normalizeCheckInRules(rules);
  return { checkInRules: stored ? { equals: stored } : { equals: Prisma.AnyNull } };
}
