export function afterReplySent(current: { text: string }, sent: { text: string }) {
  return current === sent ? { text: "" } : current;
}

/** A send waits for several requests to the mail service, well past the usual call budget. */
export const MAIL_SEND_TIMEOUT_MS = 120_000;
