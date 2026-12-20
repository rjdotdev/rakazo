import type { MessageBlock, OutgoingDraft } from "@rakazo/contracts";
import { CATALOG_APPROVAL_TOOL } from "@rakazo/contracts";
import { isRecord } from "../primitives/records.js";
import {
  approvalCardExpires,
  isApprovalAskBlock,
  toolRequiresExplicitApproval,
  unattendedApprovalExpireAfterMs,
} from "../runs/action-approval.js";

/**
 * Approval tools that must stay click-only even when not in EXPLICIT_APPROVAL_BUILTIN_TOOLS:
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

const SENSITIVE_REQUEST_KEYS = [
  "purchase",
  "purchaseApproval",
  "cardUse",
  "loginUse",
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
  runSpaceId: string;
  trigger: string;
  messageId: string;
  createdAt: Date | number;
  block: AskBlock;
  effect?: {
    id: string;
    runId: string;
    spaceId: string;
    kind: string;
    status: string;
    request?: unknown;
  };
};

export type ChatPendingApprovalSelection =
  | { kind: "eligible"; approval: ChatPendingApproval }
  | { kind: "none" | "multiple" | "sensitive" | "expired" | "unauthorized" | "missing_effect" };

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

function isSensitiveToolName(toolName: string): boolean {
  const normalized = toolName.trim().toLowerCase();
  return toolRequiresExplicitApproval(normalized) || CHAT_SENSITIVE_APPROVAL_TOOLS.has(normalized);
}

function isSensitiveArgs(toolName: string, args: unknown): boolean {
  if (!isRecord(args)) return false;
  const normalized = toolName.trim().toLowerCase();
  for (const key of SENSITIVE_REQUEST_KEYS) {
    const value = args[key];
    if (value !== undefined && value !== null && value !== false) return true;
  }
  if (ROUTINE_TOOLS.has(normalized) && isRecord(args.watch)) {
    const watchKind = args.watch.kind;
    if (watchKind === "command" || watchKind === "url") return true;
  }
  if (normalized === "browser_act" && Array.isArray(args.actions)) {
    for (const action of args.actions) {
      if (
        isRecord(action) &&
        typeof action.kind === "string" &&
        SENSITIVE_BROWSER_ACTION_KINDS.has(action.kind)
      ) {
        return true;
      }
    }
  }
  if (Array.isArray(args.tools)) {
    for (const item of args.tools) {
      if (!isRecord(item)) continue;
      const slug = typeof item.tool_slug === "string" ? item.tool_slug : "";
      if (slug && isSensitiveToolName(slug)) return true;
      if (isSensitiveArgs(slug, item.arguments)) return true;
    }
  }
  return false;
}

export function isSensitiveApprovalEffect(effect: { kind: string; request?: unknown }): boolean {
  if (isSensitiveToolName(effect.kind)) return true;
  const request = effect.request;
  if (Array.isArray(request) && request[0] === CATALOG_APPROVAL_TOOL) {
    const tag = request[1];
    const payload = request[2];
    if (tag === "direct" && isRecord(payload)) {
      const routeTool =
        isRecord(payload.route) && typeof payload.route.toolName === "string"
          ? payload.route.toolName
          : "";
      if (routeTool && isSensitiveToolName(routeTool)) return true;
      return isSensitiveArgs(routeTool, payload.args);
    }
    if (typeof tag === "string" && tag.endsWith("_execute_tool") && isRecord(payload)) {
      const slug = typeof payload.tool_slug === "string" ? payload.tool_slug : "";
      if (slug && isSensitiveToolName(slug)) return true;
      return isSensitiveArgs(slug, payload.arguments);
    }
  }
  return isSensitiveArgs(effect.kind, request);
}

/**
 * Selects the sole pending approval card eligible for chat-reply resolution.
 * Returns a typed refusal reason whenever zero, multiple, expired, unauthorized,
 * missing-effect, or sensitive cards are present.
 */
export function selectSingleChatPendingApproval(input: {
  actorUserId: string;
  spaceId: string;
  candidates: readonly ChatPendingApprovalCandidate[];
  hasOtherPendingCard?: boolean;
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
