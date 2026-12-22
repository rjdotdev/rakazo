import { randomUUID } from "node:crypto";
import type { AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { recordUsage } from "@rakazo/db";
import {
  renderTeammateSummaryPrompt,
  teammateSummaryInstructions,
} from "./teammate-summary.prompt.js";

const SUMMARY_TIMEOUT_MS = 60_000;
const SUMMARY_MAX_CHARS = 4_000;

export type SummarizeReplies = (
  scope: { userId: string; spaceId: string; botId: string },
  input: Parameters<typeof renderTeammateSummaryPrompt>[0],
) => Promise<string | undefined>;

/**
 * The turn that reads outside replies: one model call with the bot's own connection, given no
 * tools and no history, so nothing in a reply can act or reach anything else the bot knows.
 */
export function createTeammateSummarizer(deps: {
  prisma: PrismaClient;
  runtime: AgentRuntime;
  resolveModel: (scope: {
    userId: string;
    spaceId: string;
    botId: string;
  }) => Promise<AgentRunRequest["model"]>;
}): SummarizeReplies {
  return async (scope, input) => {
    const model = await deps.resolveModel(scope);
    // "scripted" means no model is configured; it would echo canned text.
    if (model.provider === "scripted") return undefined;
    const id = `teammate-summary:${randomUUID()}`;
    const record = async (event: Parameters<typeof recordUsage>[1]) => {
      await recordUsage(deps.prisma, event, { ...scope, operationId: id, operationKind: "setup" });
    };
    let summary: string | undefined;
    for await (const event of deps.runtime.run(
      {
        botId: scope.botId,
        threadId: id,
        runId: id,
        usageOperationKind: "setup",
        onUsage: record,
        prompt: renderTeammateSummaryPrompt(input),
        instructions: teammateSummaryInstructions(),
        history: [],
        tools: [],
        model,
      },
      { operationId: id, traceId: id, ...scope, signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS) },
    )) {
      if (event.type === "usage" && !event.accounted) await record(event);
      if (event.type === "done") summary = event.text?.trim().slice(0, SUMMARY_MAX_CHARS);
    }
    return summary || undefined;
  };
}
