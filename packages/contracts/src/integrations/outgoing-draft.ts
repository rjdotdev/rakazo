import { z } from "zod";
import { Id } from "../ids.js";

export const OutgoingDraftValues = z.discriminatedUnion("kind", [
  z
    .strictObject({
      kind: z.literal("email"),
      to: z.email().max(254),
      subject: z
        .string()
        .max(998)
        .regex(/^[^\r\n]*$/),
      body: z.string().max(16_000),
    })
    .refine(({ subject, body }) => subject.trim().length > 0 || body.trim().length > 0),
  z.strictObject({
    kind: z.literal("message"),
    // The connector owns its destination format. A review card takes one bounded, visible line.
    to: z.string().min(1).max(254).regex(/^\S+$/),
    body: z
      .string()
      .max(16_000)
      .refine((body) => body.trim().length > 0),
  }),
  z.strictObject({
    kind: z.literal("post"),
    // A public post has no recipient. A reply keeps the post it answers, which the card never edits.
    replyTo: z.string().min(1).max(254).regex(/^\S+$/).optional(),
    body: z
      .string()
      .max(16_000)
      .refine((body) => body.trim().length > 0),
  }),
]);
export type OutgoingDraftValues = z.infer<typeof OutgoingDraftValues>;

export const DraftAddresses = z.array(z.email().max(254)).max(100);
export const DRAFT_FILE_LIMIT = 20;
export const DraftFileHash = z.string().regex(/^[a-f0-9]{64}$/);

/** A file as it was when the card was made; the hash pins the contents the person approves. */
export const OutgoingDraftFile = z.object({
  name: z.string().min(1).max(255),
  size: z.number().int().nonnegative(),
  hash: DraftFileHash,
});
export type OutgoingDraftFile = z.infer<typeof OutgoingDraftFile>;

const argumentKey = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/)
  .max(64);

export const OutgoingDraft = z.object({
  source: z.string().min(1).max(80),
  values: OutgoingDraftValues,
  keys: z.object({
    to: argumentKey.optional(),
    body: argumentKey,
    subject: argumentKey.optional(),
    replyTo: argumentKey.optional(),
    cc: argumentKey.optional(),
    bcc: argumentKey.optional(),
    /** Set without `signature` below when the mailbox adds none, so the answer says so too. */
    signature: argumentKey.optional(),
  }),
  // These stay beside `values`, a strict object that older apps would reject with a new key.
  cc: DraftAddresses.optional(),
  bcc: DraftAddresses.optional(),
  files: z.array(OutgoingDraftFile).min(1).max(DRAFT_FILE_LIMIT).optional(),
  /** The mailbox's signature will be added. */
  signature: z.literal(true).optional(),
  // The post a reply answers, so the person can read it before approving a public reply.
  replyLink: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .optional(),
  batch: z
    .object({
      items: argumentKey,
      action: argumentKey,
      arguments: argumentKey,
      operation: z.string().min(1).max(200),
    })
    .optional(),
});
export type OutgoingDraft = z.infer<typeof OutgoingDraft>;

/** What a card says to everyone in the chat about the mailbox its email uses, never what is in it. */
export const EmailContextOutline = z.object({
  /** Names what was read from the mailbox, which only the person it belongs to can load. */
  id: Id.optional(),
  /** The mailbox adds its signature, if it has one. */
  signature: z.object({}).optional(),
  /** On a reply; `toAll` when it goes to everyone on the email it answers. */
  answered: z.object({ toAll: z.literal(true).optional() }).optional(),
});
export type EmailContextOutline = z.infer<typeof EmailContextOutline>;

/**
 * An email with a Cc, a Bcc, files or anything else that apps of the previous release would leave off
 * their draft card. Those apps show the block's own title and detail, which name every argument.
 */
export const EmailDraft = OutgoingDraft.extend({
  /** Why the card asks; the block's `detail` holds the whole request. */
  reason: z.string().optional(),
});
export type EmailDraft = z.infer<typeof EmailDraft>;

type DraftBlock = { outgoingDraft?: OutgoingDraft; emailDraft?: EmailDraft; detail?: string };

/** The draft a card shows, and why it asks. */
export function cardDraft(block: DraftBlock): { draft?: OutgoingDraft; reason?: string } {
  const { outgoingDraft, emailDraft } = block;
  return emailDraft
    ? { draft: emailDraft, reason: emailDraft.reason }
    : { draft: outgoingDraft, reason: outgoingDraft && block.detail };
}

export const CATALOG_APPROVAL_TOOL = "__rakazoCatalogTool";

export function draftBatchEntry(
  args: Record<string, unknown>,
  batch: NonNullable<OutgoingDraft["batch"]>,
) {
  const items = args[batch.items];
  if (!Array.isArray(items) || items.length !== 1) return undefined;
  const item = z.record(z.string(), z.unknown()).safeParse(items[0]).data;
  if (!item || item[batch.action] !== batch.operation) return undefined;
  const nested = z.record(z.string(), z.unknown()).safeParse(item[batch.arguments]).data;
  return nested ? { item, args: nested } : undefined;
}
