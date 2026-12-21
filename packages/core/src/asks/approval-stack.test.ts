import { describe, expect, it } from "vitest";
import type { VoiceChatMessage } from "../calls/voice-chat-groups.js";
import { groupVoiceChats } from "../calls/voice-chat-groups.js";
import { groupTranscriptApprovalStacks, resolveApprovalStackView } from "./approval-stack.js";

function mcpApproval(
  id: string,
  runId: string | undefined,
  status?: "pending" | "connected" | "dismissed",
): VoiceChatMessage {
  return {
    id,
    role: "bot",
    runId,
    blocks: [
      {
        kind: "mcp_approval",
        name: `Server ${id}`,
        serverId: `server-${id}`,
        transport: "streamable_http",
        endpoint: "https://example.test/mcp",
        needsOAuth: true,
        ...(status ? { status } : {}),
      } as VoiceChatMessage["blocks"][number],
    ],
  };
}

function actionApproval(id: string, runId: string | undefined): VoiceChatMessage {
  return {
    id,
    role: "bot",
    runId,
    blocks: [
      {
        kind: "ask",
        text: `Allow action ${id}?`,
        approvalEffectId: `effect-${id}`,
        status: "pending",
        actions: [
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ],
      },
    ],
  };
}

function text(id: string, role: "bot" | "user", body: string, runId?: string): VoiceChatMessage {
  return { id, role, runId, blocks: [{ kind: "text", text: body }] };
}

function group(messages: VoiceChatMessage[], breakBeforeIds?: ReadonlySet<string>) {
  return groupTranscriptApprovalStacks(groupVoiceChats(messages), breakBeforeIds);
}

describe("groupTranscriptApprovalStacks", () => {
  it("groups 2+ consecutive same-run pending mcp_approval cards including legacy omitted status", () => {
    const m1 = mcpApproval("m1", "run-1", "pending");
    const m2 = mcpApproval("m2", "run-1");
    const m3 = mcpApproval("m3", "run-1", "pending");

    expect(group([m1, m2, m3])).toEqual([
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:m1",
        runId: "run-1",
        messages: [m1, m2, m3],
      },
    ]);
  });

  it("leaves a single pending mcp_approval card untouched", () => {
    const m1 = mcpApproval("m1", "run-1", "pending");
    expect(group([m1])).toEqual([{ kind: "message", message: m1 }]);
  });

  it("breaks groups on connected, dismissed, or non-approval messages", () => {
    const m1 = mcpApproval("m1", "run-1", "pending");
    const connected = mcpApproval("m2", "run-1", "connected");
    const m3 = mcpApproval("m3", "run-1", "pending");
    const m4 = mcpApproval("m4", "run-1", "pending");
    const dismissed = mcpApproval("m5", "run-1", "dismissed");
    const note = text("m6", "bot", "Hold on", "run-1");
    const m7 = mcpApproval("m7", "run-1", "pending");
    const withText: VoiceChatMessage = {
      id: "m8",
      role: "bot",
      runId: "run-1",
      blocks: [{ kind: "text", text: "Context" }, ...mcpApproval("m8", "run-1", "pending").blocks],
    };

    expect(group([m1, connected, m3, m4, dismissed, note, m7, withText])).toEqual([
      { kind: "message", message: m1 },
      { kind: "message", message: connected },
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:m3",
        runId: "run-1",
        messages: [m3, m4],
      },
      { kind: "message", message: dismissed },
      { kind: "message", message: note },
      { kind: "message", message: m7 },
      { kind: "message", message: withText },
    ]);
  });

  it("keeps different runs separate and leaves runless imports and action approvals standalone", () => {
    const r1a = mcpApproval("m1", "run-1", "pending");
    const r1b = mcpApproval("m2", "run-1", "pending");
    const r2a = mcpApproval("m3", "run-2", "pending");
    const r2b = mcpApproval("m4", "run-2", "pending");
    const importA = mcpApproval("m5", undefined, "pending");
    const importB = mcpApproval("m6", undefined, "pending");
    const actionA = actionApproval("m7", "run-3");
    const actionB = actionApproval("m8", "run-3");

    expect(group([r1a, r1b, r2a, r2b, importA, importB, actionA, actionB])).toEqual([
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:m1",
        runId: "run-1",
        messages: [r1a, r1b],
      },
      {
        kind: "approvalStack",
        key: "approval-stack:run-2:m3",
        runId: "run-2",
        messages: [r2a, r2b],
      },
      { kind: "message", message: importA },
      { kind: "message", message: importB },
      { kind: "message", message: actionA },
      { kind: "message", message: actionB },
    ]);
  });

  it("allows tool activity blocks alongside a pending mcp_approval card", () => {
    const withThinking: VoiceChatMessage = {
      id: "m1",
      role: "bot",
      runId: "run-1",
      blocks: [
        { kind: "thinking", text: "Checking server" },
        ...mcpApproval("m1", "run-1", "pending").blocks,
      ],
    };
    const m2 = mcpApproval("m2", "run-1", "pending");

    expect(group([withThinking, m2])).toEqual([
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:m1",
        runId: "run-1",
        messages: [withThinking, m2],
      },
    ]);
  });

  it("breaks groups at unread and time boundaries so dividers stay on their owning message", () => {
    const read = mcpApproval("m1", "run-1", "pending");
    const firstUnread = mcpApproval("m2", "run-1", "pending");
    const secondUnread = mcpApproval("m3", "run-1", "pending");
    const nextDay = mcpApproval("m4", "run-1", "pending");

    expect(group([read, firstUnread, secondUnread, nextDay], new Set(["m2", "m4"]))).toEqual([
      { kind: "message", message: read },
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:m2",
        runId: "run-1",
        messages: [firstUnread, secondUnread],
      },
      { kind: "message", message: nextDay },
    ]);
  });

  it("preserves voice chat boundaries while stacking consecutive lifted mcp_approval cards", () => {
    const call1: VoiceChatMessage = {
      id: "c1",
      role: "user",
      callId: "call-1",
      runId: "run-1",
      blocks: [{ kind: "text", text: "Connect servers" }],
    };
    const m1 = mcpApproval("m1", "run-1", "pending");
    const m2 = mcpApproval("m2", "run-1", "pending");
    const call2: VoiceChatMessage = {
      id: "c2",
      role: "bot",
      callId: "call-1",
      runId: "run-1",
      blocks: [{ kind: "text", text: "Authorize both" }],
    };

    const items = group([call1, m1, m2, call2]);
    expect(items.map((item) => item.kind)).toEqual(["voiceChat", "approvalStack", "voiceChat"]);
    expect(items[1]).toMatchObject({
      kind: "approvalStack",
      runId: "run-1",
      messages: [m1, m2],
    });
  });

  it("resolves view state by member id across head resolution and arrivals", () => {
    const m2 = mcpApproval("m2", "run-1", "pending");
    const m3 = mcpApproval("m3", "run-1", "pending");
    const m4 = mcpApproval("m4", "run-1", "pending");

    expect(
      resolveApprovalStackView([m2, m3], new Set(["m1", "m2", "m3"]), new Set(["m3"])),
    ).toEqual({
      expanded: true,
      activeIndex: 1,
      activeMessageId: "m3",
    });
    expect(resolveApprovalStackView([m2, m3, m4], new Set(), new Set(["m3"]))).toEqual({
      expanded: false,
      activeIndex: 1,
      activeMessageId: "m3",
    });
    expect(resolveApprovalStackView([m2, m3], new Set(), new Set(["m1"]))).toEqual({
      expanded: false,
      activeIndex: 0,
      activeMessageId: "m2",
    });
  });
});
