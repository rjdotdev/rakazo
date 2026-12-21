import { escapePromptData } from "@rakazo/contracts";
import type { ChatPendingApproval, ChatPendingApprovalSelection } from "@rakazo/core";
import { redactSecrets, sliceWellFormed } from "@rakazo/core";
import { MAX_APPROVAL_SUMMARY_LENGTH } from "../../approvals/approval-ask.js";

export const PENDING_APPROVAL_UNAVAILABLE_MESSAGE =
  "No eligible approval card is waiting for a chat reply.";

export const PENDING_APPROVAL_REFUSALS: Record<
  Exclude<ChatPendingApprovalSelection["kind"], "eligible">,
  [string, string]
> = {
  none: ["no_pending_approval", "No eligible pending approval card was found in this chat."],
  multiple: [
    "multiple_pending_approvals",
    "More than one approval card is pending in this chat; leave them for the user on the card.",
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
  wrong_bot: [
    "wrong_approval_bot",
    "This approval card belongs to another bot; leave it for that bot or the card.",
  ],
  wrong_reply_target: [
    "wrong_reply_target",
    "The user replied to a different message; leave this approval card pending.",
  ],
  superseded: [
    "approval_reply_superseded",
    "A newer user message arrived; leave this approval card pending.",
  ],
  missing_effect: [
    "approval_effect_missing",
    "This approval card is no longer awaiting a decision.",
  ],
  after_reply: [
    "approval_after_reply",
    "This approval card appeared after the user sent their message; leave it for the user on the card.",
  ],
};

export const PENDING_APPROVAL_INLINE_REFUSALS = {
  invalidArgs: ["invalid_approval_resolution", "Provide decision (allow or deny)."] as const,
  unavailable: [
    "pending_approval_unavailable",
    "Approvals can only be answered from the owner's direct chat reply.",
  ] as const,
  tainted: [
    "approval_turn_tainted",
    "Outside content or steering entered this turn; leave the approval card for the user.",
  ] as const,
  alreadyAnswered: [
    "approval_already_answered",
    "This approval card was already answered.",
  ] as const,
  stale: [
    "approval_stale",
    "The pending approval changed or is no longer eligible; leave it for the user on the card.",
  ] as const,
};

function boundedEscaped(text: string, secrets: string[]): string {
  return escapePromptData(
    sliceWellFormed(redactSecrets(text.trim(), secrets), MAX_APPROVAL_SUMMARY_LENGTH),
  );
}

/** Per-turn note with bounded, escaped facts for the single eligible approval card. */
export function pendingApprovalPrompt(approval: ChatPendingApproval, secrets: string[]): string {
  const lines = [`Action: ${boundedEscaped(approval.text, secrets)}`];
  if (approval.detail?.trim()) {
    lines.push(`Detail: ${boundedEscaped(approval.detail, secrets)}`);
  }
  const draft = approval.outgoingDraft?.values;
  if (draft) {
    if (draft.kind === "email") {
      lines.push(`To: ${boundedEscaped(draft.to, secrets)}`);
      lines.push(`Subject: ${boundedEscaped(draft.subject, secrets)}`);
    } else if (draft.kind === "message") {
      lines.push(`To: ${boundedEscaped(draft.to, secrets)}`);
    } else if (draft.replyTo) {
      lines.push(`Reply to: ${boundedEscaped(draft.replyTo, secrets)}`);
    }
    lines.push(`Body: ${boundedEscaped(draft.body, secrets)}`);
  }
  return lines.join("\n");
}
