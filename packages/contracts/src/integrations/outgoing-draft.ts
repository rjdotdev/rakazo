import { z } from "zod";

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

const DraftAddresses = z.array(z.email().max(254)).max(100);
const DRAFT_FILE_LIMIT = 20;
const DraftFileHash = z.string().regex(/^[a-f0-9]{64}$/);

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

/** What the person's mailbox says about an email a card sends. Shown only; never sent or answered. */
export const EmailContext = z.object({
  /** The address it goes out from. */
  from: z.string().max(320).optional(),
  /** Present when the mailbox adds its signature; without `text` when that could not be read. */
  signature: z.object({ text: z.string().min(1).max(2_000).optional() }).optional(),
  /** Present on a reply; empty when the email it answers could not be read. */
  answered: z
    .object({
      subject: z.string().max(998).optional(),
      from: z.string().max(320).optional(),
      /** Where the mail service sends the reply, when that is not `from`. */
      replyTo: z.string().max(320).optional(),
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

/** Only a committed card replaces local edits with the server's reviewed values. */
export function outgoingDraftPresentation(
  card: {
    status?: "pending" | "answered";
    answer?: string;
    expired?: true;
    emailContext?: EmailContext;
  },
  stored: OutgoingDraftValues,
  edited: OutgoingDraftValues,
  canAnswer: boolean,
  submitted?: string,
) {
  const resolved = card.status === "answered" ? card.answer : undefined;
  const decision = resolved ?? submitted;
  const status = card.expired
    ? "expired"
    : decision === "deny"
      ? "discarded"
      : decision
        ? "approved"
        : canAnswer
          ? "pending"
          : "inactive";
  const shown = card.status === "answered" ? stored : edited;
  const isPost = shown.kind === "post";
  return {
    status,
    shown,
    isEmail: shown.kind === "email",
    isPost,
    isReply: Boolean(isPost ? shown.replyTo : card.emailContext?.answered),
  };
}

export function outgoingDraftAnswer(values: OutgoingDraftValues): string {
  return JSON.stringify({ outgoingDraft: values });
}

/** Repeats the Cc, Bcc and file hashes the card showed, which an app that hid them cannot do. */
export const OutgoingDraftAnswer = z.strictObject({
  outgoingDraft: OutgoingDraftValues,
  cc: DraftAddresses.optional(),
  bcc: DraftAddresses.optional(),
  files: z.array(DraftFileHash).max(DRAFT_FILE_LIMIT).optional(),
  signature: z.literal(false).optional(),
});

/** What a person can change on an email besides its text. */
export function outgoingDraftExtras(draft: OutgoingDraft) {
  return {
    cc: draft.cc?.join(", ") ?? "",
    bcc: draft.bcc?.join(", ") ?? "",
    signature: draft.signature === true,
  };
}

/** The answer Send submits, or undefined while a field is not valid. */
export function outgoingDraftSubmission(
  draft: OutgoingDraft,
  values: OutgoingDraftValues,
  extras: ReturnType<typeof outgoingDraftExtras>,
): string | undefined {
  const addresses = (text: string) => text.split(/[\s,;]+/).filter(Boolean);
  const { success, data } = OutgoingDraftAnswer.safeParse({
    outgoingDraft: values,
    ...(draft.cc ? { cc: addresses(extras.cc) } : {}),
    ...(draft.bcc ? { bcc: addresses(extras.bcc) } : {}),
    ...(draft.files ? { files: draft.files.map(({ hash }) => hash) } : {}),
    ...(draft.signature && !extras.signature ? { signature: false } : {}),
  });
  return success ? JSON.stringify(data) : undefined;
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
