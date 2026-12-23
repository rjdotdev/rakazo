import { getLogger } from "@rakazo/logging";
import type { RunContext } from "../../runs/assembly/run-context.js";
import { isSubagentToolExecution } from "../../runs/lifecycle/run-effects.js";
import type { ToolCall, ToolHandlers } from "../../runs/tools/run-tool-gate.js";
import { claimUnlessClaimed } from "../team-chat/team-chat-tools.js";
import type { TeammateRequester, TeammateRequests } from "./teammate-requests.js";
import { TeammateRefusal } from "./teammate-requests.js";
import {
  FIND_TEAMMATES,
  findTeammatesArgs,
  MESSAGE_TEAMMATES,
  preparedShareArgs,
  preparedTeammatesArgs,
  READ_TEAMMATE_REPLIES,
  SHARE_TEAMMATE_REPLY,
} from "./teammate-tools.tool-definition.js";

/** Who is asking, from the run alone, never from arguments. */
async function teammateRequester(ctx: RunContext): Promise<TeammateRequester> {
  const { userId, spaceId, botId, trigger } = ctx.run;
  // A link is one per bot and person, so a chat-app run of theirs came through it.
  const identity =
    trigger === "messaging"
      ? await ctx.deps.prisma.messagingIdentity.findUnique({
          where: { botId_userId: { botId, userId } },
          select: { id: true },
        })
      : null;
  return {
    userId,
    spaceId,
    botId,
    threadId: ctx.source.conversationThreadId ?? ctx.thread.id,
    identityId: identity?.id ?? null,
  };
}

const UNAVAILABLE = { error: "Messaging teammates is not available in this run." };

/** The service's answer, with its refusals as the tool's error. */
async function answered(ctx: RunContext, call: ToolCall, work: () => Promise<unknown>) {
  try {
    return call.finish(await work());
  } catch (error) {
    if (error instanceof TeammateRefusal) return call.finish({ error: error.message });
    getLogger().warn("teammate tool failed", { error });
    return call.finish({ error: "The chat app could not be reached. Try again later." });
  }
}

/** The message the run is answering now: what the person last added mid-run, else its source. */
async function requestMessageId(ctx: RunContext) {
  const steered = await ctx.deps.prisma.steeringMessage.findFirst({
    where: { runId: ctx.runId, claimedAt: { not: null }, originTrigger: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { messageId: true },
  });
  return steered?.messageId ?? ctx.run.sourceMessageId;
}

/**
 * Checks a teammate tool call before it runs. A new message is resolved to the names and exact
 * text the approval card shows and binds; an approved replay keeps what was approved.
 */
export async function prepareTeammateCall(
  ctx: RunContext,
  call: {
    name: string;
    args: Record<string, unknown>;
    executionId: string;
    nextApprovedTool?: string | null;
  },
): Promise<
  | { refused: [string, string] }
  | Awaited<ReturnType<TeammateRequests["prepare" | "prepareShare"]>>
  | undefined
> {
  const { name, args, executionId, nextApprovedTool } = call;
  if (isSubagentToolExecution(executionId) || !ctx.tools.offered.some((t) => t.name === name))
    return { refused: ["teammates_unavailable", UNAVAILABLE.error] };
  const service = ctx.deps.teammates;
  const sends = name === MESSAGE_TEAMMATES || name === SHARE_TEAMMATE_REPLY;
  if (!sends || nextApprovedTool === name || !service) return;
  try {
    const requester = await teammateRequester(ctx);
    if (name === SHARE_TEAMMATE_REPLY) return await service.prepareShare(requester, args);
    return await service.prepare(
      requester,
      args,
      ctx.secrets,
      ctx.context.signal,
      await requestMessageId(ctx),
    );
  } catch (error) {
    if (!(error instanceof TeammateRefusal)) throw error;
    return { refused: ["teammates_request_invalid", error.message] };
  }
}

export const teammateTools: ToolHandlers = {
  [FIND_TEAMMATES]: async (ctx, call) => {
    const input = findTeammatesArgs.safeParse(call.args);
    const service = ctx.deps.teammates;
    if (!service || !input.success) return call.finish(UNAVAILABLE);
    return answered(ctx, call, async () =>
      service.find(await teammateRequester(ctx), input.data.query, ctx.context.signal),
    );
  },
  [MESSAGE_TEAMMATES]: async (ctx, call) => {
    const service = ctx.deps.teammates;
    if (!service) return call.finish(UNAVAILABLE);
    const prior = await claimUnlessClaimed(call);
    if (prior !== undefined) return prior;
    // The arguments are the prepared request the person approved (see prepareTeammateCall).
    const request = preparedTeammatesArgs.safeParse(call.args);
    if (!request.success) return call.finish(UNAVAILABLE);
    return answered(ctx, call, async () =>
      service.send(
        await teammateRequester(ctx),
        `${ctx.run.id}:${call.effectKey}`,
        request.data,
        ctx.context.signal,
      ),
    );
  },
  [SHARE_TEAMMATE_REPLY]: async (ctx, call) => {
    const service = ctx.deps.teammates;
    if (!service) return call.finish(UNAVAILABLE);
    const prior = await claimUnlessClaimed(call);
    if (prior !== undefined) return prior;
    const approved = preparedShareArgs.safeParse(call.args);
    if (!approved.success) return call.finish(UNAVAILABLE);
    return answered(ctx, call, async () =>
      service.share(
        await teammateRequester(ctx),
        approved.data,
        `${ctx.run.id}:${call.effectKey}`,
        ctx.context.signal,
      ),
    );
  },
  [READ_TEAMMATE_REPLIES]: async (ctx, call) => {
    const service = ctx.deps.teammates;
    if (!service) return call.finish(UNAVAILABLE);
    return answered(ctx, call, async () => service.recent(await teammateRequester(ctx)));
  },
};
