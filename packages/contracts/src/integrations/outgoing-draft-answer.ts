import { z } from "zod";
import type { EmailContextOutline, OutgoingDraft } from "./outgoing-draft.js";
import {
  DRAFT_FILE_LIMIT,
  DraftAddresses,
  DraftFileHash,
  OutgoingDraftValues,
} from "./outgoing-draft.js";

/** Only a committed card replaces local edits with the server's reviewed values. */
export function outgoingDraftPresentation(
  card: {
    status?: "pending" | "answered";
    answer?: string;
    expired?: true;
    emailContext?: EmailContextOutline;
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
