import { escapePromptData } from "@rakazo/contracts";
import type { ChatPendingApproval } from "@rakazo/core";
import { redactSecrets, sliceWellFormed } from "@rakazo/core";
import { MAX_APPROVAL_SUMMARY_LENGTH } from "../../approvals/approval-ask.js";
import { RESOLVE_PENDING_APPROVAL_TOOL } from "./resolve-pending-approval.tool-definition.js";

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
