import type { MessageBlock, OutgoingDraft, RoutineWatch } from "@rakazo/contracts";
import { CATALOG_APPROVAL_TOOL } from "@rakazo/contracts";
import { isRecord } from "../primitives/records.js";
import {
  approvalCardExpires,
  connectorKindFromToolName,
  isApprovalAskBlock,
  isPurchaseConnectorKind,
  isPurchaseTool,
  toolAllowsStandingApproval,
  unattendedApprovalExpireAfterMs,
} from "../runs/action-approval.js";
import {
  boundDirectApprovalDetails,
  catalogApprovalDetails,
  watchFromTool,
} from "../runs/approval/approval-request.js";

/**
 * Approval tools that must stay click-only even when standing rules exist:
 * payments, credentials, own-computer grants, own instruction/settings changes, and new spaces.
 */
const CHAT_SENSITIVE_APPROVAL_TOOLS: ReadonlySet<string> = new Set([
  "update_bot",
  "request_secret",
  "secret_request",
  "generate_secret",
  "connect_credential_proxy",
  "request_purchase",
  "paid_request",
  "user_computer_shell",
  "user_computer_observe",
  "user_computer_act",
  "create_space",
]);

const ROUTINE_TOOLS: ReadonlySet<string> = new Set([
  "schedule_create",
  "schedule_update",
  "create_child_routine",
]);

const MANDATORY_APPROVAL_WATCH_KINDS: ReadonlySet<RoutineWatch["kind"]> = new Set([
  "command",
  "http",
  "restock",
]);

const SENSITIVE_REQUEST_KEYS = [
  "purchase",
  "purchaseApproval",
  "cardUse",
  "cardApproval",
  "loginUse",
  "loginApproval",
  "previousInstructions",
  "credential",
  "oneTimeCode",
] as const;

const SENSITIVE_BROWSER_ACTION_KINDS: ReadonlySet<string> = new Set([
  "fill_card",
  "fill_secret",
  "fill_code",
  "fill_pay_token",
]);

type AskBlock = Extract<MessageBlock, { kind: "ask" }>;

export type ChatPendingApproval = {
  threadId: string;
  runId: string;
  messageId: string;
  approvalEffectId: string;
  text: string;
  detail?: string;
  outgoingDraft?: OutgoingDraft;
};

export type ChatPendingApprovalCandidate = {
  threadId: string;
  runId: string;
  runStatus: string;
  runUserId: string;
  runBotId: string;
  runSpaceId: string;
  trigger: string;
  messageId: string;
  messageSeq?: number;
  createdAt: Date | number;
  block: AskBlock;
  effect?: {
    id: string;
    runId: string;
    spaceId: string;
    kind: string;
    status: string;
    request?: unknown;
    batchActions?: unknown;
  };
};

export type ChatPendingApprovalSelection =
  | { kind: "eligible"; approval: ChatPendingApproval }
  | {
      kind:
        | "none"
        | "multiple"
        | "sensitive"
        | "expired"
        | "unauthorized"
        | "wrong_bot"
        | "wrong_reply_target"
        | "superseded"
        | "missing_effect"
        | "after_reply";
    };

function isUnattendedApprovalExpired(input: {
  trigger: string;
  createdAt: Date | number;
  nowMs?: number;
}): boolean {
  if (!approvalCardExpires(input.trigger)) return false;
  const createdMs = input.createdAt instanceof Date ? input.createdAt.getTime() : input.createdAt;
  const nowMs = input.nowMs ?? Date.now();
  return nowMs - createdMs >= unattendedApprovalExpireAfterMs();
}

export function isSensitiveApprovalBlock(block: AskBlock): boolean {
  return Boolean(
    block.input === "secret" ||
      block.credential ||
      block.oneTimeCode ||
      block.replaces ||
      block.loginFields ||
      block.receipt ||
      block.instructionUpdate ||
      block.settingsUpdate ||
      block.routineUpdate,
  );
}

function isSensitiveApprovalToolName(
  toolName: string,
  connectorKind?: string,
  readOnly?: boolean,
  vettedRead?: boolean,
): boolean {
  const normalized = toolName.trim().toLowerCase();
  if (!toolAllowsStandingApproval(normalized) || CHAT_SENSITIVE_APPROVAL_TOOLS.has(normalized)) {
    return true;
  }
  const kind = connectorKind ?? connectorKindFromToolName(toolName);
  return isPurchaseConnectorKind(kind) || isPurchaseTool(toolName, kind, readOnly, vettedRead);
}

function isSensitiveArgs(toolName: string, args: unknown): boolean {
  if (args === undefined || args === null) return false;
  if (!isRecord(args)) return true;
  const normalized = toolName.trim().toLowerCase();
  for (const key of SENSITIVE_REQUEST_KEYS) {
    const value = args[key];
    if (value !== undefined && value !== null && value !== false) return true;
  }
  if (ROUTINE_TOOLS.has(normalized) && args.watch !== undefined && args.watch !== null) {
    const watch = watchFromTool(args.watch);
    if (!watch || MANDATORY_APPROVAL_WATCH_KINDS.has(watch.kind)) return true;
  }
  if (normalized === "browser_act" && args.actions !== undefined && args.actions !== null) {
    if (!Array.isArray(args.actions)) return true;
    for (const action of args.actions) {
      if (!isRecord(action)) return true;
      if (typeof action.kind === "string" && SENSITIVE_BROWSER_ACTION_KINDS.has(action.kind)) {
        return true;
      }
    }
  }
  if (args.tools !== undefined && args.tools !== null) {
    if (!Array.isArray(args.tools)) return true;
    for (const item of args.tools) {
      if (!isRecord(item)) return true;
      const slug = typeof item.tool_slug === "string" ? item.tool_slug : "";
      if (!slug || isSensitiveApprovalToolName(slug)) return true;
      if (isSensitiveArgs(slug, item.arguments)) return true;
    }
  }
  return false;
}

function isSensitiveBatchActions(batchActions: unknown): boolean {
  if (batchActions === undefined || batchActions === null) return false;
  if (!Array.isArray(batchActions) || batchActions.length === 0) return true;
  for (const entry of batchActions) {
    if (typeof entry === "string") {
      if (!entry.trim() || isSensitiveApprovalToolName(entry)) return true;
    } else if (isRecord(entry) && typeof entry.path === "string" && entry.path.trim()) {
      const kind = typeof entry.connectionName === "string" ? entry.connectionName : undefined;
      if (isSensitiveApprovalToolName(entry.path, kind)) return true;
    } else {
      return true;
    }
  }
  return false;
}

export function isSensitiveApprovalEffect(effect: {
  kind: string;
  request?: unknown;
  batchActions?: unknown;
}): boolean {
  if (isSensitiveApprovalToolName(effect.kind)) return true;
  if (isSensitiveBatchActions(effect.batchActions)) return true;
  const request = effect.request;
  if (request === undefined || request === null) return false;
  if (Array.isArray(request)) {
    const bound = boundDirectApprovalDetails(request, CATALOG_APPROVAL_TOOL);
    if (bound) {
      return (
        isSensitiveApprovalToolName(bound.route.toolName) ||
        isSensitiveArgs(bound.route.toolName, bound.args)
      );
    }
    const catalog = catalogApprovalDetails(request, CATALOG_APPROVAL_TOOL);
    if (catalog) {
      if (isSensitiveApprovalToolName(catalog.toolName)) return true;
      if (catalog.route && isSensitiveApprovalToolName(catalog.route.toolName)) return true;
      const slug = typeof catalog.args.tool_slug === "string" ? catalog.args.tool_slug : undefined;
      if (slug && isSensitiveApprovalToolName(slug)) return true;
      const innerTool = catalog.route?.toolName ?? slug ?? catalog.toolName;
      if (isSensitiveArgs(innerTool, catalog.args)) return true;
      if (
        catalog.args.arguments !== undefined &&
        isSensitiveArgs(innerTool, catalog.args.arguments)
      ) {
        return true;
      }
      return false;
    }
    return true;
  }
  if (!isRecord(request)) return true;
  return isSensitiveArgs(effect.kind, request);
}

/** Evaluated in the approval gate where resolved tool names, routes, and mandatory flags are known. */
export function isChatApprovalEligibleCall(
  blocked: boolean,
  tools: readonly {
    name: string;
    connectorKind?: string;
    readOnly?: boolean;
    vettedRead?: boolean;
  }[],
  effect: { kind: string; request?: unknown; batchActions?: unknown },
): boolean {
  if (blocked) return false;
  if (
    tools.some((tool) =>
      isSensitiveApprovalToolName(tool.name, tool.connectorKind, tool.readOnly, tool.vettedRead),
    )
  ) {
    return false;
  }
  return !isSensitiveApprovalEffect(effect);
}

/**
 * Selects the sole pending approval card eligible for chat-reply resolution.
 * Counts all pending cards across the thread before narrowing by bot or quote.
 */
export function selectSingleChatPendingApproval(input: {
  actorUserId: string;
  actorBotId?: string;
  spaceId: string;
  candidates: readonly ChatPendingApprovalCandidate[];
  hasOtherPendingCard?: boolean;
  maxMessageSeq?: number;
  replyTargetIds?: readonly string[];
  supersededByNewerMessage?: boolean;
  requireGateFlag?: boolean;
  nowMs?: number;
}): ChatPendingApprovalSelection {
  const active: ChatPendingApprovalCandidate[] = [];
  let sawExpired = false;

  for (const candidate of input.candidates) {
    const { block } = candidate;
    if (!isApprovalAskBlock(block) || block.status === "answered") continue;
    if (
      block.expired ||
      isUnattendedApprovalExpired({
        trigger: candidate.trigger,
        createdAt: candidate.createdAt,
        nowMs: input.nowMs,
      })
    ) {
      sawExpired = true;
      continue;
    }
    if (candidate.runStatus !== "waiting_input") continue;
    active.push(candidate);
  }

  if (active.length === 0) return { kind: sawExpired ? "expired" : "none" };
  if (active.length > 1 || input.hasOtherPendingCard) return { kind: "multiple" };

  const target = active[0]!;
  if (target.runSpaceId !== input.spaceId || target.runUserId !== input.actorUserId) {
    return { kind: "unauthorized" };
  }
  if (input.supersededByNewerMessage) return { kind: "superseded" };
  if (input.actorBotId !== undefined && target.runBotId !== input.actorBotId) {
    return { kind: "wrong_bot" };
  }
  if (
    input.replyTargetIds &&
    input.replyTargetIds.length > 0 &&
    input.replyTargetIds.some((id) => id !== target.messageId)
  ) {
    return { kind: "wrong_reply_target" };
  }
  if (
    input.maxMessageSeq !== undefined &&
    (target.messageSeq === undefined || target.messageSeq >= input.maxMessageSeq)
  ) {
    return { kind: "after_reply" };
  }
  if ((input.requireGateFlag ?? true) && target.block.chatApprovalEligible !== true) {
    return { kind: "sensitive" };
  }
  if (isSensitiveApprovalBlock(target.block)) return { kind: "sensitive" };

  const effectId = target.block.approvalEffectId;
  const effect = target.effect;
  if (
    !effectId ||
    !effect ||
    effect.id !== effectId ||
    effect.runId !== target.runId ||
    effect.spaceId !== input.spaceId ||
    effect.status !== "intended"
  ) {
    return { kind: "missing_effect" };
  }
  if (isSensitiveApprovalEffect(effect)) return { kind: "sensitive" };

  return {
    kind: "eligible",
    approval: {
      threadId: target.threadId,
      runId: target.runId,
      messageId: target.messageId,
      approvalEffectId: effectId,
      text: target.block.text,
      ...(target.block.detail ? { detail: target.block.detail } : {}),
      ...(target.block.outgoingDraft ? { outgoingDraft: target.block.outgoingDraft } : {}),
    },
  };
}
