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

const DraftBcc = z.array(z.email().max(254)).max(100);
const DraftFileHash = z.string().regex(/^[a-f0-9]{64}$/);
const DRAFT_FILE_LIMIT = 20;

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
    bcc: argumentKey.optional(),
    signature: argumentKey.optional(),
  }),
  // These stay beside `values`, a strict object that older apps would reject with a new key.
  bcc: DraftBcc.optional(),
  files: z.array(OutgoingDraftFile).min(1).max(DRAFT_FILE_LIMIT).optional(),
  /** The mailbox's signature will be added; false once the person removed it. */
  signature: z.boolean().optional(),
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

/** Only a committed card replaces local edits with the server's reviewed values. */
export function outgoingDraftPresentation(
  card: { status?: "pending" | "answered"; answer?: string; expired?: true },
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
    isReply: isPost && Boolean(shown.replyTo),
  };
}

export function outgoingDraftAnswer(values: OutgoingDraftValues): string {
  return JSON.stringify({ outgoingDraft: values });
}

/** Repeats the Bcc and file hashes the card showed, which an app that hid them cannot do. */
export const OutgoingDraftAnswer = z.strictObject({
  outgoingDraft: OutgoingDraftValues,
  bcc: DraftBcc.optional(),
  files: z.array(DraftFileHash).max(DRAFT_FILE_LIMIT).optional(),
  signature: z.literal(false).optional(),
});

/** What a person can change on an email besides its text. */
export function outgoingDraftExtras(draft: OutgoingDraft) {
  return { bcc: draft.bcc?.join(", ") ?? "", signature: draft.signature === true };
}

/** The rows a card shows for them; no row when there is nothing to show. */
export function outgoingDraftRows(
  card: { status?: "pending" | "answered" },
  draft: OutgoingDraft,
  edited: ReturnType<typeof outgoingDraftExtras>,
  status: ReturnType<typeof outgoingDraftPresentation>["status"],
) {
  const { bcc } = card.status === "answered" ? outgoingDraftExtras(draft) : edited;
  return {
    bcc: bcc || (status === "pending" && draft.bcc) ? bcc : undefined,
    // Once the draft is settled, nothing more will be added.
    signature: edited.signature && (status === "pending" || status === "inactive"),
  };
}

/** The answer Send submits, or undefined while a field is not valid. */
export function outgoingDraftSubmission(
  draft: OutgoingDraft,
  values: OutgoingDraftValues,
  extras: ReturnType<typeof outgoingDraftExtras>,
): string | undefined {
  const { success, data } = OutgoingDraftAnswer.safeParse({
    outgoingDraft: values,
    ...(draft.bcc ? { bcc: extras.bcc.split(/[\s,;]+/).filter(Boolean) } : {}),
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
