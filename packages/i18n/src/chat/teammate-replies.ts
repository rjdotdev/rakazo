import { t } from "@lingui/core/macro";

export function teammateRepliesTitle(): string {
  return t`Teammate replies`;
}

export function teammateUnansweredLabel(state: "no_answer" | "not_sent" | "unconfirmed"): string {
  if (state === "no_answer") return t`No answer`;
  if (state === "not_sent") return t`Not sent`;
  return t`Could not confirm it was sent`;
}
