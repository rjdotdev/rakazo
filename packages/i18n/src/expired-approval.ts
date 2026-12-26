import { t } from "@lingui/core/macro";

/** A closed card. One the person approved is closed only when what it approved was not sent. */
export function expiredApprovalLabel(answer: string | undefined): string {
  return answer && answer !== "deny" ? t`Expired, not sent` : t`Expired`;
}
