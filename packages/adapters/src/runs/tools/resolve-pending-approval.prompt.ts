import { escapePromptData } from "@rakazo/contracts";
import type { ChatPendingApproval, ChatPendingApprovalSelection } from "@rakazo/core";
import { redactSecrets, sliceWellFormed } from "@rakazo/core";
import { MAX_APPROVAL_SUMMARY_LENGTH } from "../../approvals/approval-ask.js";
import { RESOLVE_PENDING_APPROVAL_TOOL } from "./resolve-pending-approval.tool-definition.js";

export const PENDING_APPROVAL_UNAVAILABLE_MESSAGE =
  "No eligible approval card is waiting for a chat reply.";

export const PENDING_APPROVAL_REFUSALS: Record<
  Exclude<ChatPendingApprovalSelection["kind"], "eligible">,
  [string, string]
> = {
  none: ["no_pending_approval", "No eligible pending approval card was found in this chat."],
  multiple: [
    "multiple_pending_approvals",
    "More than one approval card is pending in this chat; ask the user to answer on the card.",
  ],
  sensitive: [
    "sensitive_approval",
    "This approval card requires answering directly on the card instead of in chat.",
  ],
  expired: ["approval_expired", "This approval card has expired and cannot be answered."],
  unauthorized: [
    "unauthorized_actor",
    "Only the user who owns this approval request can answer it.",
  ],
  missing_effect: [
    "approval_effect_missing",
    "This approval card is no longer awaiting a decision.",
  ],
  after_reply: [
    "approval_after_reply",
    "This approval card appeared after the user sent their message; ask them to answer on the card.",
  ],
};

export const PENDING_APPROVAL_INLINE_REFUSALS = {
  invalidArgs: [
    "invalid_approval_resolution",
    "Provide exact message_id, approval_effect_id, and decision (allow or deny).",
  ] as const,
  unavailable: [
    "pending_approval_unavailable",
    "Approvals can only be answered from the owner's direct chat reply.",
  ] as const,
  mismatch: [
    "approval_card_mismatch",
    "The supplied card IDs do not match the single pending approval card.",
  ] as const,
  alreadyAnswered: [
    "approval_already_answered",
    "This approval card was already answered.",
  ] as const,
  notPending: [
    "approval_not_pending",
    "This approval request is no longer awaiting an answer.",
  ] as const,
};

/** Per-turn note describing the single eligible pending approval card; stays outside the cached prefix. */
export function pendingApprovalPrompt(approval: ChatPendingApproval, secrets: string[]): string {
  const title = escapePromptData(
    sliceWellFormed(redactSecrets(approval.text.trim(), secrets), MAX_APPROVAL_SUMMARY_LENGTH),
  );
  const detail = approval.detail?.trim()
    ? `\nAction detail: ${escapePromptData(
        sliceWellFormed(
          redactSecrets(approval.detail.trim(), secrets),
          MAX_APPROVAL_SUMMARY_LENGTH,
        ),
      )}`
    : "";
  return [
    "Exactly one non-sensitive approval card is currently waiting for the user in this chat.",
    `message_id: ${escapePromptData(approval.messageId)}`,
    `approval_effect_id: ${escapePromptData(approval.approvalEffectId)}`,
    `Action: ${title}${detail}`,
    `Call ${RESOLVE_PENDING_APPROVAL_TOOL} with these exact IDs and decision "allow" or "deny" only when the user's current message clearly approves or denies this pending action (in any language, including typos or paraphrases).`,
    "Do not call it for questions, requests to change the action, unrelated messages, or uncertainty; leave the card pending and reply normally.",
  ].join("\n");
}
