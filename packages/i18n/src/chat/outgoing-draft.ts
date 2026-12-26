import { ph, t } from "@lingui/core/macro";
import type {
  MessageBlock,
  OutgoingDraftValues,
  outgoingDraftPresentation,
} from "@rakazo/contracts";
import { outgoingDraftExtras } from "@rakazo/contracts";
import { expiredApprovalLabel } from "../approval-action.js";
import { errorText } from "../user-error.js";

type Status = ReturnType<typeof outgoingDraftPresentation>["status"];

/** How a draft that is no longer open ended. */
export function outgoingDraftStatus(status: Exclude<Status, "pending">, answer?: string): string {
  if (status === "expired") return expiredApprovalLabel(answer);
  if (status === "discarded") return t`Discarded`;
  return status === "approved" ? t`Approved` : t`No longer active`;
}

/** Why an answer did not go through; the draft stays open. */
export function outgoingDraftFailure(error: unknown, isEmail: boolean, answer?: string): string {
  if (!isEmail || answer === "deny") return errorText(error, t`Couldn’t submit the draft`);
  const reason = errorText(error, "");
  return reason
    ? t`The email could not be sent. ${ph({ reason })}`
    : t`The email could not be sent.`;
}

/** An email draft as plain text for the clipboard. */
export function outgoingDraftText(
  values: Extract<OutgoingDraftValues, { kind: "email" }>,
  { cc, bcc }: Pick<ReturnType<typeof outgoingDraftExtras>, "cc" | "bcc">,
): string {
  return [
    `${t`To`}: ${values.to}`,
    ...(cc ? [`${t`Cc`}: ${cc}`] : []),
    ...(bcc ? [`${t`Bcc`}: ${bcc}`] : []),
    ...(values.subject ? [`${t`Subject`}: ${values.subject}`] : []),
    "",
    values.body,
  ].join("\n");
}

/** The text of a message's sent or discarded email draft; undefined for any other message. */
export function settledDraftText(blocks: readonly MessageBlock[]): string | undefined {
  for (const block of blocks) {
    if (block.kind !== "ask" || block.status !== "answered") continue;
    const { outgoingDraft: draft } = block;
    if (draft?.values.kind === "email")
      return outgoingDraftText(draft.values, outgoingDraftExtras(draft));
  }
  return undefined;
}
