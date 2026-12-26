import type { EmailContext, MessageBlock } from "@rakazo/contracts";
import {
  cardDraft,
  outgoingDraftExtras,
  outgoingDraftPresentation,
  outgoingDraftSubmission,
} from "@rakazo/contracts";
import { answeredEmailText } from "@rakazo/core";
import { useState } from "react";

/** A drafted email, message or post as the person edits it, and the answer Send submits. */
export function useOutgoingDraft(
  block: Extract<MessageBlock, { kind: "ask" }>,
  canAnswer: boolean,
  answer: { input?: string; pending: boolean; error: Error | null },
  context: EmailContext | undefined,
) {
  const { reason, ...card } = cardDraft(block);
  const draft = card.draft!;
  const [values, setValues] = useState(draft.values);
  const [edited, setExtras] = useState(() => outgoingDraftExtras(draft));
  const presentation = outgoingDraftPresentation(
    block,
    draft.values,
    values,
    canAnswer,
    !answer.pending && !answer.error ? answer.input : undefined,
  );
  const extras = block.status === "answered" ? outgoingDraftExtras(draft) : edited;
  const open = presentation.status === "pending";
  const invalid = (key: "cc" | "bcc") =>
    !outgoingDraftSubmission(draft, draft.values, {
      ...outgoingDraftExtras(draft),
      [key]: edited[key],
    });
  return {
    ...presentation,
    draft,
    /** Why the card asks. */
    reason,
    values,
    setValues,
    extras,
    open,
    /** The rows for the copies an email has. One the person emptied stays, so it can be filled again. */
    copies: (["cc", "bcc"] as const)
      .filter((key) => extras[key] || (open && draft[key]))
      .map((key) => ({
        key,
        value: extras[key],
        invalid: invalid(key),
        onChange: (value: string) => setExtras((now) => ({ ...now, [key]: value })),
      })),
    showsSignature:
      extras.signature &&
      (open || presentation.status === "inactive" || Boolean(context?.signature?.text)),
    removeSignature: () => setExtras((now) => ({ ...now, signature: false })),
    submission: outgoingDraftSubmission(draft, values, edited),
    sending: answer.pending && answer.input !== "deny",
  };
}

/** How an app reads what a card's mailbox said: once, since it is written once, with the card. */
export function emailContextRead(id: string | undefined) {
  return { input: { id: id ?? "" }, enabled: Boolean(id), staleTime: Number.POSITIVE_INFINITY };
}

/** The email a reply answers: its first lines until the person opens it. */
export function useAnsweredEmail(
  { text, date }: NonNullable<EmailContext["answered"]>,
  locale: string,
) {
  const [expanded, setExpanded] = useState(false);
  return {
    expanded,
    toggle: () => setExpanded((now) => !now),
    quoted: text ? answeredEmailText(text, expanded) : undefined,
    sent: date
      ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
          new Date(date),
        )
      : undefined,
  };
}
