import type { MessageBlock } from "@rakazo/contracts";
import { CATALOG_APPROVAL_TOOL } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { UNATTENDED_APPROVAL_EXPIRE_AFTER_MS } from "../runs/action-approval.js";
import {
  boundDirectApprovalRequest,
  catalogApprovalRequest,
} from "../runs/approval/approval-request.js";
import type { ChatPendingApprovalCandidate } from "./chat-approval.js";
import {
  isChatApprovalEligibleCall,
  isSensitiveApprovalBlock,
  isSensitiveApprovalEffect,
  selectSingleChatPendingApproval,
} from "./chat-approval.js";

type AskBlock = Extract<MessageBlock, { kind: "ask" }>;

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);

const makeAsk = (overrides: Partial<AskBlock> = {}): AskBlock => ({
  kind: "ask",
  text: "Allow sending email?",
  approvalEffectId: "eff-1",
  chatApprovalEligible: true,
  status: "pending",
  actions: [
    { id: "allow", label: "Allow once" },
    { id: "deny", label: "Deny" },
  ],
  ...overrides,
});

const makeCandidate = (
  overrides: Partial<ChatPendingApprovalCandidate> = {},
): ChatPendingApprovalCandidate => ({
  threadId: "thread-1",
  runId: "run-1",
  runStatus: "waiting_input",
  runUserId: "user-1",
  runBotId: "bot-1",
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
});

const select = (overrides: Partial<Parameters<typeof selectSingleChatPendingApproval>[0]> = {}) =>
  selectSingleChatPendingApproval({
    actorUserId: "user-1",
    actorBotId: "bot-1",
    spaceId: "space-1",
    candidates: [makeCandidate()],
    maxMessageSeq: 2,
    nowMs: NOW,
    ...overrides,
  });

describe("selectSingleChatPendingApproval", () => {
  it("returns the sole eligible pre-reply card and ignores already-answered cards", () => {
    const answered = makeCandidate({
      messageId: "msg-old",
      block: makeAsk({ approvalEffectId: "eff-old", status: "answered", answer: "allow" }),
    });
    expect(select({ candidates: [answered, makeCandidate()] })).toEqual({
      threadId: "thread-1",
      runId: "run-1",
      messageId: "msg-1",
      approvalEffectId: "eff-1",
      text: "Allow sending email?",
    });
    expect(select({ replyTargetIds: ["msg-1"] })?.messageId).toBe("msg-1");
  });

  const botBCard = makeCandidate({
    messageId: "msg-b",
    runId: "run-2",
    runBotId: "bot-b",
    block: makeAsk({ approvalEffectId: "eff-2" }),
    effect: {
      id: "eff-2",
      runId: "run-2",
      spaceId: "space-1",
      kind: "send_email",
      status: "intended",
    },
  });

  it.each([
    ["two pending cards across bots", { candidates: [makeCandidate(), botBCard] }],
    ["another pending card kind", { hasOtherPendingCard: true }],
    ["wrong bot", { actorBotId: "bot-2" }],
    ["unrelated quote", { replyTargetIds: ["msg-other"] }],
    ["mixed quotes", { replyTargetIds: ["msg-1", "msg-other"] }],
    ["superseded by newer message", { supersededByNewerMessage: true }],
    [
      "missing gate eligibility flag",
      { candidates: [makeCandidate({ block: makeAsk({ chatApprovalEligible: undefined }) })] },
    ],
    ["card at reply seq", { maxMessageSeq: 1 }],
    ["card after reply seq", { maxMessageSeq: 0 }],
    [
      "wrong actor",
      {
        actorUserId: "user-2",
        candidates: [
          makeCandidate({ block: makeAsk({ receipt: { items: [], amountSource: "page" } }) }),
        ],
      },
    ],
    ["wrong space", { spaceId: "space-2" }],
    ["expired flag", { candidates: [makeCandidate({ block: makeAsk({ expired: true }) })] }],
    [
      "unattended expiry window",
      {
        candidates: [
          makeCandidate({
            trigger: "routine",
            createdAt: new Date(NOW - UNATTENDED_APPROVAL_EXPIRE_AFTER_MS),
          }),
        ],
      },
    ],
  ])("rejects %s", (_label, overrides) => {
    expect(select(overrides)).toBeUndefined();
  });

  it.each<Partial<AskBlock>>([
    { input: "secret" },
    { receipt: { items: [], amountSource: "page" } },
    { instructionUpdate: { botId: "bot-1", before: "a", after: "b", reason: "update" } },
    { settingsUpdate: { botId: "bot-1", before: {}, after: {} } },
    { routineUpdate: { changes: [{ field: "prompt", before: "old", after: "new" }] } },
    { oneTimeCode: { origin: "https://example.test" } },
    { replaces: { id: "cred-1", origin: "https://example.test" } },
    { loginFields: ["Email", "Password"] },
  ])("blocks sensitive ask block %o", (override) => {
    const block = makeAsk(override);
    expect(isSensitiveApprovalBlock(block)).toBe(true);
    expect(select({ candidates: [makeCandidate({ block })] })).toBeUndefined();
  });

  it.each<Parameters<typeof isSensitiveApprovalEffect>[0]>([
    { kind: "request_purchase" },
    { kind: "paid_request" },
    { kind: "STRIPE_CREATE_CHARGE", request: { amount: 1000, currency: "usd" } },
    { kind: "custom_charge_card", request: { amount: 500 } },
    { kind: "PAYPAL_SEND_PAYMENT", request: { amount: 20 } },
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
    { kind: "browser_act", request: { cardApproval: { card: "Visa" } } },
    { kind: "browser_act", request: { loginUse: { site: "https://example.test" } } },
    { kind: "browser_act", request: { loginApproval: { site: "https://example.test" } } },
    { kind: "browser_act", request: { actions: [{ kind: "fill_card", ref: "e1" }] } },
    { kind: "browser_act", request: { actions: [{ kind: "fill_secret", ref: "e1" }] } },
    { kind: "schedule_create", request: { watch: { kind: "command", command: "ls" } } },
    { kind: "schedule_create", request: { watch: { kind: "http", url: "https://example.test" } } },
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
      request: boundDirectApprovalRequest(
        { connectorId: "composio", resourceId: "stripe", toolName: "STRIPE_CREATE_CHARGE" },
        { amount: 1000, currency: "usd" },
        CATALOG_APPROVAL_TOOL,
      ),
    },
    {
      kind: CATALOG_APPROVAL_TOOL,
      request: boundDirectApprovalRequest(
        { connectorId: "mac", resourceId: "local", toolName: "send_mac_message" },
        {},
        CATALOG_APPROVAL_TOOL,
      ),
    },
    {
      kind: CATALOG_APPROVAL_TOOL,
      request: boundDirectApprovalRequest(
        { connectorId: "mcp", resourceId: "srv", toolName: "resume" },
        { execution_id: "exec-1" },
        CATALOG_APPROVAL_TOOL,
      ),
    },
    {
      kind: CATALOG_APPROVAL_TOOL,
      request: catalogApprovalRequest(
        "composio_execute_tool",
        { tool_slug: "STRIPE_CREATE_CHARGE", arguments: { amount: 1000, currency: "usd" } },
        CATALOG_APPROVAL_TOOL,
      ),
    },
    {
      kind: CATALOG_APPROVAL_TOOL,
      request: catalogApprovalRequest(
        "composio_execute_tool",
        { tool_slug: "" },
        CATALOG_APPROVAL_TOOL,
      ),
    },
    {
      kind: CATALOG_APPROVAL_TOOL,
      request: catalogApprovalRequest(
        "composio_execute_tool",
        { tool_slug: "   " },
        CATALOG_APPROVAL_TOOL,
      ),
    },
    {
      kind: CATALOG_APPROVAL_TOOL,
      request: catalogApprovalRequest(
        "composio_execute_tool",
        { tool_slug: 123 },
        CATALOG_APPROVAL_TOOL,
      ),
    },
    {
      kind: CATALOG_APPROVAL_TOOL,
      request: catalogApprovalRequest(
        "composio_execute_tool",
        { arguments: { tools: [{ tool_slug: "STRIPE_CREATE_CHARGE", arguments: {} }] } },
        CATALOG_APPROVAL_TOOL,
      ),
    },
    {
      kind: "COMPOSIO_MULTI_EXECUTE_TOOL",
      request: {
        tools: [
          { tool_slug: "GMAIL_SEND_EMAIL", arguments: {} },
          { tool_slug: "STRIPE_CREATE_CHARGE", arguments: { amount: 1000, currency: "usd" } },
        ],
      },
    },
    {
      kind: "batch_tool",
      batchActions: [{ path: "STRIPE_CREATE_CHARGE", connectionName: "stripe" }],
    },
    { kind: "batch_tool", batchActions: [] },
    { kind: "connector_tool", request: [CATALOG_APPROVAL_TOOL, "future_tag", {}] },
    { kind: "connector_tool", request: ["unknown"] },
    { kind: "connector_tool", request: "raw-string-payload" },
  ])("blocks sensitive effect %o", (effect) => {
    expect(isSensitiveApprovalEffect(effect)).toBe(true);
  });

  it("allows ordinary non-payment send and multi-execute effects", () => {
    expect(isSensitiveApprovalEffect({ kind: "send_email", request: { to: "a@b.test" } })).toBe(
      false,
    );
    expect(
      isSensitiveApprovalEffect({
        kind: CATALOG_APPROVAL_TOOL,
        request: catalogApprovalRequest(
          "composio_execute_tool",
          { tool_slug: "GMAIL_SEND_EMAIL", arguments: { to: "a@b.test" } },
          CATALOG_APPROVAL_TOOL,
        ),
      }),
    ).toBe(false);
    expect(
      isSensitiveApprovalEffect({
        kind: "COMPOSIO_MULTI_EXECUTE_TOOL",
        request: { tools: [{ tool_slug: "GMAIL_SEND_EMAIL", arguments: { to: "a@b.test" } }] },
      }),
    ).toBe(false);
  });

  it("evaluates gate eligibility using resolved tool metadata and blocked flags", () => {
    const tools = [{ name: "GMAIL_SEND_EMAIL", connectorKind: "gmail", readOnly: false }];
    const effect = { kind: "GMAIL_SEND_EMAIL", request: { to: "a@b.test" } };
    expect(isChatApprovalEligibleCall(false, tools, effect)).toBe(true);
    expect(isChatApprovalEligibleCall(true, tools, effect)).toBe(false);
    expect(
      isChatApprovalEligibleCall(
        false,
        [{ name: "STRIPE_CREATE_CHARGE", connectorKind: "stripe", readOnly: false }],
        effect,
      ),
    ).toBe(false);
    expect(
      isChatApprovalEligibleCall(
        false,
        [{ name: "STRIPE_GET_BALANCE", connectorKind: "stripe", readOnly: false }],
        effect,
      ),
    ).toBe(false);
  });
});
