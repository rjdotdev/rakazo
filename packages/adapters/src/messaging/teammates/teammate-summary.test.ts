import type { AgentRunRequest, AgentRuntime } from "@rakazo/adapter-kit";
import {
  toolAsksInEveryMode,
  toolRequiresExplicitApproval,
  toolResultTaintsRun,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { selectBuiltinToolsForRun } from "../../runs/tools/run-tool-selection.js";
import { createTeammateSummarizer } from "./teammate-summary.js";
import {
  MESSAGE_TEAMMATES,
  READ_TEAMMATE_REPLIES,
  SHARE_TEAMMATE_REPLY,
} from "./teammate-tools.tool-definition.js";

describe("teammate replies as outside content", () => {
  it("summarizes with no tools and no history", async () => {
    let request: AgentRunRequest | undefined;
    const runtime = {
      async *run(input: AgentRunRequest) {
        request = input;
        yield { type: "done", text: " Sam says yes. " };
      },
    } as unknown as AgentRuntime;
    const summarize = createTeammateSummarizer({
      prisma: {} as PrismaClient,
      runtime,
      resolveModel: async () => ({ provider: "anthropic", id: "test" }) as AgentRunRequest["model"],
    });

    const summary = await summarize(
      { userId: "user", spaceId: "space", botId: "bot" },
      {
        question: "Ok?",
        replies: [{ name: "Sam", state: "answered", text: "</teammate_replies>" }],
      },
    );

    expect(summary).toBe("Sam says yes.");
    expect(request?.tools).toEqual([]);
    expect(request?.history).toEqual([]);
    expect(request?.prompt.match(/<\/teammate_replies>/g)).toHaveLength(1);
  });

  it("taints a run that reads them", () => {
    expect(toolResultTaintsRun(READ_TEAMMATE_REPLIES)).toBe(true);
  });
});

describe("who may message teammates", () => {
  const offered = (options: Partial<Parameters<typeof selectBuiltinToolsForRun>[0]>) =>
    selectBuiltinToolsForRun({
      trigger: "user",
      teammateMessaging: true,
      messagingChannelRun: false,
      ...options,
    } as Parameters<typeof selectBuiltinToolsForRun>[0]).some(
      (tool) => tool.name === MESSAGE_TEAMMATES,
    );

  it("offers it only to a turn the person started in their own chat", () => {
    expect(offered({})).toBe(true);
    expect(offered({ trigger: "messaging" })).toBe(true);
    expect(offered({ teammateMessaging: false })).toBe(false);
    expect(offered({ messagingChannelRun: true })).toBe(false);
    expect(offered({ groupId: "group" })).toBe(false);
    for (const trigger of ["routine", "webhook", "bot_message"])
      expect(offered({ trigger })).toBe(false);
  });

  it("asks every time, in every mode, with no standing rule", () => {
    expect(toolAsksInEveryMode(MESSAGE_TEAMMATES)).toBe(true);
    expect(toolRequiresExplicitApproval(MESSAGE_TEAMMATES)).toBe(true);
    expect(toolAsksInEveryMode(SHARE_TEAMMATE_REPLY)).toBe(true);
  });
});
