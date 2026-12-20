import type { MessageBlock } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { groupVoiceChats } from "../calls/voice-chat-groups.js";
import type { ApprovalStackMessage } from "./approval-stack.js";
import { groupApprovalStacks, groupTranscriptApprovalStacks } from "./approval-stack.js";

function approval(
  id: string,
  runId: string | undefined,
  overrides: {
    status?: "pending" | "answered";
    expired?: true;
    answer?: string;
    effectId?: string;
    extra?: Partial<Extract<MessageBlock, { kind: "ask" }>>;
  } = {},
): ApprovalStackMessage {
  return {
    id,
    role: "bot",
    runId,
    blocks: [
      {
        kind: "ask",
        text: `Allow action ${id}?`,
        approvalEffectId: overrides.effectId ?? `effect-${id}`,
        status: overrides.status ?? "pending",
        ...(overrides.expired ? { expired: true as const } : {}),
        ...(overrides.answer ? { answer: overrides.answer } : {}),
        actions: [
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ],
        ...overrides.extra,
      },
    ],
  };
}

function mcpApproval(
  id: string,
  runId: string | undefined,
  status: "pending" | "connected" | "dismissed" = "pending",
): ApprovalStackMessage {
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
        status,
      },
    ],
  };
}

function text(
  id: string,
  role: "bot" | "user",
  body: string,
  runId?: string,
): ApprovalStackMessage {
  return { id, role, runId, blocks: [{ kind: "text", text: body }] };
}

describe("groupApprovalStacks", () => {
  it("groups 2+ consecutive pending approval cards sharing runId and card kind", () => {
    const a1 = approval("m1", "run-1");
    const a2 = approval("m2", "run-1");
    const a3 = approval("m3", "run-1");

    expect(groupApprovalStacks([a1, a2, a3])).toEqual([
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:action_approval:m1",
        runId: "run-1",
        cardKind: "action_approval",
        messages: [a1, a2, a3],
      },
    ]);
  });

  it("leaves a single pending approval card untouched", () => {
    const a1 = approval("m1", "run-1");
    expect(groupApprovalStacks([a1])).toEqual([{ kind: "message", message: a1 }]);
  });

  it("breaks groups on answered or expired approval cards", () => {
    const a1 = approval("m1", "run-1");
    const a2 = approval("m2", "run-1", { status: "answered", answer: "allow" });
    const a3 = approval("m3", "run-1");
    const a4 = approval("m4", "run-1");
    const a5 = approval("m5", "run-1", { expired: true });
    const a6 = approval("m6", "run-1");

    expect(groupApprovalStacks([a1, a2, a3, a4, a5, a6])).toEqual([
      { kind: "message", message: a1 },
      { kind: "message", message: a2 },
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:action_approval:m3",
        runId: "run-1",
        cardKind: "action_approval",
        messages: [a3, a4],
      },
      { kind: "message", message: a5 },
      { kind: "message", message: a6 },
    ]);
  });

  it("keeps different runIds separate", () => {
    const r1a = approval("m1", "run-1");
    const r1b = approval("m2", "run-1");
    const r2a = approval("m3", "run-2");
    const r2b = approval("m4", "run-2");

    expect(groupApprovalStacks([r1a, r1b, r2a, r2b])).toEqual([
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:action_approval:m1",
        runId: "run-1",
        cardKind: "action_approval",
        messages: [r1a, r1b],
      },
      {
        kind: "approvalStack",
        key: "approval-stack:run-2:action_approval:m3",
        runId: "run-2",
        cardKind: "action_approval",
        messages: [r2a, r2b],
      },
    ]);
  });

  it("separates different card kinds and ignores non-approval or runless cards", () => {
    const a1 = approval("m1", "run-1");
    const mcp1 = mcpApproval("m2", "run-1");
    const mcp2 = mcpApproval("m3", "run-1");
    const mcpDone = mcpApproval("m4", "run-1", "connected");
    const noRun1 = approval("m5", undefined);
    const noRun2 = approval("m6", undefined);
    const question: ApprovalStackMessage = {
      id: "m7",
      role: "bot",
      runId: "run-1",
      blocks: [{ kind: "ask", text: "Which city?", status: "pending" }],
    };

    expect(groupApprovalStacks([a1, mcp1, mcp2, mcpDone, noRun1, noRun2, question])).toEqual([
      { kind: "message", message: a1 },
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:mcp_approval:m2",
        runId: "run-1",
        cardKind: "mcp_approval",
        messages: [mcp1, mcp2],
      },
      { kind: "message", message: mcpDone },
      { kind: "message", message: noRun1 },
      { kind: "message", message: noRun2 },
      { kind: "message", message: question },
    ]);
  });

  it("breaks groups on interleaved non-approval messages and excludes specialized asks", () => {
    const a1 = approval("m1", "run-1");
    const note = text("m2", "bot", "Hold on", "run-1");
    const a2 = approval("m3", "run-1");
    const withText: ApprovalStackMessage = {
      id: "m4",
      role: "bot",
      runId: "run-1",
      blocks: [{ kind: "text", text: "Context" }, ...approval("m4", "run-1").blocks],
    };
    const payment = approval("m5", "run-1", {
      extra: { receipt: { items: [], amount: "$5", amountSource: "page" } },
    });
    const payment2 = approval("m6", "run-1", {
      extra: { receipt: { items: [], amount: "$10", amountSource: "page" } },
    });

    expect(groupApprovalStacks([a1, note, a2, withText, payment, payment2])).toEqual([
      { kind: "message", message: a1 },
      { kind: "message", message: note },
      { kind: "message", message: a2 },
      { kind: "message", message: withText },
      { kind: "message", message: payment },
      { kind: "message", message: payment2 },
    ]);
  });

  it("allows tool activity blocks alongside a single pending approval card", () => {
    const withThinking: ApprovalStackMessage = {
      id: "m1",
      role: "bot",
      runId: "run-1",
      blocks: [
        { kind: "thinking", text: "Checking permissions" },
        ...approval("m1", "run-1").blocks,
      ],
    };
    const a2 = approval("m2", "run-1");

    expect(groupApprovalStacks([withThinking, a2])).toEqual([
      {
        kind: "approvalStack",
        key: "approval-stack:run-1:action_approval:m1",
        runId: "run-1",
        cardKind: "action_approval",
        messages: [withThinking, a2],
      },
    ]);
  });
});

describe("groupTranscriptApprovalStacks", () => {
  it("preserves voice chat boundaries while stacking lifted pending approvals", () => {
    const call1 = {
      id: "c1",
      role: "user",
      callId: "call-1",
      runId: "run-1",
      blocks: [{ kind: "text" as const, text: "Run checks" }],
    };
    const a1 = { ...approval("m1", "run-1"), blocks: [...approval("m1", "run-1").blocks] };
    const a2 = { ...approval("m2", "run-1"), blocks: [...approval("m2", "run-1").blocks] };
    const call2 = {
      id: "c2",
      role: "bot",
      callId: "call-1",
      runId: "run-1",
      blocks: [{ kind: "text" as const, text: "Waiting for approvals" }],
    };

    const items = groupTranscriptApprovalStacks(groupVoiceChats([call1, a1, a2, call2]));
    expect(items.map((item) => item.kind)).toEqual(["voiceChat", "approvalStack", "voiceChat"]);
    expect(items[1]).toMatchObject({
      kind: "approvalStack",
      runId: "run-1",
      messages: [a1, a2],
    });
  });
});
