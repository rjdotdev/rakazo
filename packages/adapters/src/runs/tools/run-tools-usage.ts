import type { UsageBreakdown } from "@rakazo/contracts";
import { readUsageReport } from "@rakazo/db";
import { usageReportArgs } from "../../tools/usage-report.tool-definition.js";
import type { RunContext } from "../assembly/run-context.js";
import { isSubagentToolExecution } from "../lifecycle/run-effects.js";
import type { ToolCall } from "./run-tool-gate.js";

const TOP = 5;

type Costed = { costUsd: number | null; totalTokens: number | null };

/** A call with no recorded price is "unknown", never zero, and ranks after every known cost. */
const cost = (usd: number | null) => usd ?? "unknown";
const byCost = (a: Costed, b: Costed) =>
  Number(a.costUsd === null) - Number(b.costUsd === null) ||
  (b.costUsd ?? 0) - (a.costUsd ?? 0) ||
  (b.totalTokens ?? 0) - (a.totalTokens ?? 0);
const topByCost = <T extends Costed>(rows: readonly T[]) => [...rows].sort(byCost).slice(0, TOP);

const measures = (
  row: Pick<UsageBreakdown["totals"], "modelCalls" | "inputTokens" | "outputTokens" | "costUsd">,
) => ({
  modelCalls: row.modelCalls,
  inputTokens: row.inputTokens,
  outputTokens: row.outputTokens,
  costUsd: cost(row.costUsd),
});

export async function usageReport(ctx: RunContext, call: ToolCall) {
  const { run, source } = ctx;
  // Spend and routine names are the owner's: nothing outside their own conversation may read them.
  if (
    !source.ownerStartedRun ||
    source.messagingChannelRun ||
    isSubagentToolExecution(call.executionId) ||
    (await ctx.trust.receivedOutsideMessage())
  )
    return call.finish({ error: "Usage is shown only in a chat the user started." });
  const input = usageReportArgs.safeParse(call.args);
  if (!input.success)
    return call.finish({
      error: input.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join(" "),
    });
  const { prisma } = ctx.deps;
  const { bot_id: botId, days } = input.data;
  const inSpace = { id: botId, spaceId: run.spaceId };
  if (botId && !(await prisma.bot.findFirst({ where: inSpace, select: { id: true } })))
    return call.finish({ error: `No bot with id "${botId}" in this space.` });
  const { usage, routines } = await readUsageReport(prisma, {
    userId: run.userId,
    spaceId: run.spaceId,
    botId,
    days,
  });
  return call.finish({
    days,
    totals: { runs: usage.totals.runs, ...measures(usage.totals) },
    perDay: usage.overTime.map((point) => ({ date: point.date, ...measures(point) })),
    topModels: topByCost(usage.models).map((model) => ({
      provider: model.provider,
      model: model.model,
      ...measures(model),
    })),
    topBots: topByCost(usage.bots).map((bot) => ({
      id: bot.id,
      name: bot.name,
      runs: bot.runs,
      ...measures(bot),
    })),
    routines: routines.map((routine) => ({
      id: routine.id,
      name: routine.name,
      bot: routine.botName,
      runs: routine.runs,
      failedRuns: routine.failedRuns,
      slowestRunSeconds: routine.slowestRunSeconds,
    })),
  });
}
