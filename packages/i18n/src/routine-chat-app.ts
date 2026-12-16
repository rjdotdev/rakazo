import { t } from "@lingui/core/macro";
import { messagingProviderName } from "@rakazo/core";

/** A chat app's message trigger, named the same on web and mobile: "Slack message". */
export function chatMessageTriggerLabel(provider: string): string {
  const app = messagingProviderName(provider);
  // An id with no display name is not shown as is.
  if (app === provider) return t`Message event`;
  return t`${app} message`;
}
