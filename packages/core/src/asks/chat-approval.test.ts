import type { MessageBlock } from "@rakazo/contracts";
import { CATALOG_APPROVAL_TOOL } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { UNATTENDED_APPROVAL_EXPIRE_AFTER_MS } from "../runs/action-approval.js";
import type { ChatPendingApprovalCandidate } from "./chat-approval.js";
import {
  isSensitiveApprovalBlock,
  isSensitiveApprovalEffect,
  selectSingleChatPendingApproval,
} from "./chat-approval.js";

type AskBlock = Extract<MessageBlock, { kind: "ask" }>;

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

function makeAsk(overrides: Partial<AskBlock> = {}): AskBlock {
  return {
    kind: "ask",
    text: "Allow sending email?",
    approvalEffectId: "eff-1",
    status: "pending",
    actions: [
      { id: "allow", label: "Allow once" },
      { id: "deny", label: "Deny" },
    ],
    ...overrides,
  };
}

function makeCandidate(
  overrides: Partial<ChatPendingApprovalCandidate> = {},
): ChatPendingApprovalCandidate {
  return {
    threadId: "thread-1",
    runId: "run-1",
    runStatus: "waiting_input",
    runUserId: "user-1",
    runSpaceId: "space-1",
    trigger: "user",
    messageId: "msg-1",
    messageSeq: 1,
    createdAt: new Date(NOW - 5_000),
    block: makeAsk(),
    effect: {
      id: "eff-1",
      runId: "run-1",
      spaceId: "space-1",
      kind: "send_email",
      status: "intended",
      request: { to: "alex@example.test", subject: "Hi" },
    },
    ...overrides,
  };
}

describe("selectSingleChatPendingApproval", () => {
  it("returns the single eligible non-sensitive approval card", () => {
    const result = selectSingleChatPendingApproval({
      actorUserId: "user-1",
      spaceId: "space-1",
      candidates: [makeCandidate()],
      maxMessageSeq: 2,
      nowMs: NOW,
    });
    expect(result).toEqual({
      kind: "eligible",
      approval: {
        threadId: "thread-1",
        runId: "run-1",
        messageId: "msg-1",
        approvalEffectId: "eff-1",
        text: "Allow sending email?",
      },
    });
  });

  it("rejects cards posted at or after the reply sequence", () => {
    expect(
      selectSingleChatPendingApproval({
        actorUserId: "user-1",
        spaceId: "space-1",
        candidates: [makeCandidate({ messageSeq: 5 })],
        maxMessageSeq: 5,
        nowMs: NOW,
      }),
    ).toEqual({ kind: "after_reply" });

    expect(
      selectSingleChatPendingApproval({
        actorUserId: "user-1",
        spaceId: "space-1",
        candidates: [makeCandidate({ messageSeq: 6 })],
        maxMessageSeq: 5,
        nowMs: NOW,
      }),
    ).toEqual({ kind: "after_reply" });
  });

  it("ignores already-answered cards when one unanswered card remains", () => {
    const answered = makeCandidate({
      messageId: "msg-old",
      block: makeAsk({ approvalEffectId: "eff-old", status: "answered", answer: "allow" }),
    });
    const result = selectSingleChatPendingApproval({
      actorUserId: "user-1",
      spaceId: "space-1",
      candidates: [answered, makeCandidate()],
      nowMs: NOW,
    });
    expect(result.kind).toBe("eligible");
  });

  it("rejects when more than one pending approval card exists or another card waits", () => {
    expect(
      selectSingleChatPendingApproval({
        actorUserId: "user-1",
        spaceId: "space-1",
        candidates: [
          makeCandidate({ messageId: "msg-1" }),
          makeCandidate({
            messageId: "msg-2",
            runId: "run-2",
            block: makeAsk({ approvalEffectId: "eff-2" }),
            effect: {
              id: "eff-2",
              runId: "run-2",
              spaceId: "space-1",
              kind: "send_email",
              status: "intended",
            },
          }),
        ],
        nowMs: NOW,
      }),
    ).toEqual({ kind: "multiple" });

    expect(
      selectSingleChatPendingApproval({
        actorUserId: "user-1",
        spaceId: "space-1",
        candidates: [makeCandidate()],
        hasOtherPendingCard: true,
        nowMs: NOW,
      }),
    ).toEqual({ kind: "multiple" });
  });

  it("rejects unauthorized actors and wrong spaces before revealing card details", () => {
    expect(
      selectSingleChatPendingApproval({
        actorUserId: "user-2",
        spaceId: "space-1",
        candidates: [
          makeCandidate({ block: makeAsk({ receipt: { items: [], amountSource: "page" } }) }),
        ],
        nowMs: NOW,
      }),
    ).toEqual({ kind: "unauthorized" });

    expect(
      selectSingleChatPendingApproval({
        actorUserId: "user-1",
        spaceId: "space-2",
        candidates: [makeCandidate()],
        nowMs: NOW,
      }),
    ).toEqual({ kind: "unauthorized" });
  });

  it("rejects expired cards by flag or unattended expiry window", () => {
    expect(
      selectSingleChatPendingApproval({
        actorUserId: "user-1",
        spaceId: "space-1",
        candidates: [makeCandidate({ block: makeAsk({ expired: true }) })],
        nowMs: NOW,
      }),
    ).toEqual({ kind: "expired" });

    expect(
      selectSingleChatPendingApproval({
        actorUserId: "user-1",
        spaceId: "space-1",
        candidates: [
          makeCandidate({
            trigger: "routine",
            createdAt: new Date(NOW - UNATTENDED_APPROVAL_EXPIRE_AFTER_MS),
          }),
        ],
        nowMs: NOW,
      }),
    ).toEqual({ kind: "expired" });
  });

  it("classifies sensitive approval block fields as ineligible", () => {
    const blocks: AskBlock[] = [
      makeAsk({ input: "secret" }),
      makeAsk({ receipt: { items: [], amountSource: "page" } }),
      makeAsk({
        instructionUpdate: { botId: "bot-1", before: "a", after: "b", reason: "update" },
      }),
      makeAsk({
        settingsUpdate: {
          botId: "bot-1",
          before: {},
          after: {},
        },
      }),
      makeAsk({
        routineUpdate: {
          changes: [{ field: "prompt", before: "old", after: "new" }],
        },
      }),
      makeAsk({ oneTimeCode: { origin: "https://example.test" } }),
      makeAsk({ replaces: { id: "cred-1", origin: "https://example.test" } }),
      makeAsk({ loginFields: ["Email", "Password"] }),
    ];
    for (const block of blocks) {
      expect(isSensitiveApprovalBlock(block)).toBe(true);
      expect(
        selectSingleChatPendingApproval({
          actorUserId: "user-1",
          spaceId: "space-1",
          candidates: [makeCandidate({ block })],
          nowMs: NOW,
        }),
      ).toEqual({ kind: "sensitive" });
    }
  });

  it("classifies sensitive tools, watches, MCP continuations, and catalog-wrapped actions as ineligible", () => {
    const effects: Array<{ kind: string; request?: unknown }> = [
      { kind: "request_purchase" },
      { kind: "paid_request" },
      { kind: "secret_request" },
      { kind: "connect_credential_proxy" },
      { kind: "suggest_approval_rule" },
      { kind: "set_child_instructions" },
      { kind: "respond_agent_connection" },
      { kind: "send_mac_message" },
      { kind: "claim_email_address" },
      { kind: "place_call" },
      { kind: "user_computer_shell" },
      { kind: "user_computer_act" },
      { kind: "create_space" },
      { kind: "resume" },
      { kind: "installed__install-1__resume" },
      { kind: "mcp__server__resume" },
      { kind: "update_bot", request: { previousInstructions: "", instructions: "new" } },
      { kind: "browser_act", request: { purchase: { amount: "$10" } } },
      { kind: "browser_act", request: { cardUse: { card: "Visa" } } },
      { kind: "browser_act", request: { loginUse: { site: "https://example.test" } } },
      { kind: "browser_act", request: { actions: [{ kind: "fill_card", ref: "e1" }] } },
      { kind: "browser_act", request: { actions: [{ kind: "fill_secret", ref: "e1" }] } },
      { kind: "schedule_create", request: { watch: { kind: "command", command: "ls" } } },
      {
        kind: "schedule_create",
        request: { watch: { kind: "http", url: "https://example.test" } },
      },
      {
        kind: "schedule_create",
        request: { watch: { kind: "restock", url: "https://example.test/item" } },
      },
      {
        kind: "schedule_create",
        request: { watch: JSON.stringify({ kind: "command", command: "ls" }) },
      },
      {
        kind: "schedule_create",
        request: { watch: JSON.stringify({ kind: "http", url: "https://example.test" }) },
      },
      { kind: "schedule_create", request: { watch: "not-json" } },
      {
        kind: CATALOG_APPROVAL_TOOL,
        request: [
          CATALOG_APPROVAL_TOOL,
          "direct",
          { route: { toolName: "send_mac_message" }, args: {} },
        ],
      },
      {
        kind: CATALOG_APPROVAL_TOOL,
        request: [
          CATALOG_APPROVAL_TOOL,
          "direct",
          { route: { toolName: "resume" }, args: { execution_id: "exec-1" } },
        ],
      },
      {
        kind: CATALOG_APPROVAL_TOOL,
        request: [
          CATALOG_APPROVAL_TOOL,
          "composio_execute_tool",
          { arguments: { tools: [{ tool_slug: "REQUEST_PURCHASE", arguments: {} }] } },
        ],
      },
    ];
    for (const effect of effects) {
      expect(isSensitiveApprovalEffect(effect)).toBe(true);
    }
    expect(isSensitiveApprovalEffect({ kind: "send_email", request: { to: "a@b.test" } })).toBe(
      false,
    );
  });
});
