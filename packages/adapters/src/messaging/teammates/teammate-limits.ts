/** Server-enforced bounds on messaging teammates. */
export const TEAMMATE_LIMITS = {
  recipientsPerRequest: 10,
  /** Recipients one person may message in a day, across requests. */
  recipientsPerRequesterPerDay: 30,
  /** Requests one person may receive in a day, from everyone in their workspace. */
  receivedPerRecipientPerDay: 3,
  messageMaxLength: 2_000,
  replyMaxLength: 2_000,
  forwardMaxLength: 4_000,
  expiryMs: 24 * 60 * 60_000,
} as const;
