import { z } from "zod";

export const REPLY_RECIPIENT_LIMIT = 500;

/** An `EmailContextOutline` with what the mailbox holds. Shown only to its owner; never sent or answered. */
export const EmailContext = z.object({
  /** The address it goes out from. */
  from: z.string().max(320).optional(),
  /** Without `text` when that could not be read. */
  signature: z.object({ text: z.string().min(1).max(2_000).optional() }).optional(),
  /** Empty when the email it answers could not be read. */
  answered: z
    .object({
      toAll: z.literal(true).optional(),
      subject: z.string().max(998).optional(),
      from: z.string().max(320).optional(),
      /** Everyone the mail service sends the reply to, when that is not just `from`. */
      replyTo: z.array(z.string().max(320)).min(1).max(REPLY_RECIPIENT_LIMIT).optional(),
      date: z.iso.datetime().optional(),
      text: z.string().max(4_000).optional(),
      link: z
        .url({ protocol: /^https$/ })
        .max(2_048)
        .optional(),
    })
    .optional(),
});
export type EmailContext = z.infer<typeof EmailContext>;
