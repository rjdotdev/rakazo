import type { ConnectorTool, MailboxFacts, OutgoingDraftDescriptor } from "@rakazo/adapter-kit";
import type { EmailContext } from "@rakazo/contracts";
import { isRecord, markHiddenCharacters, redactSecrets, sliceWellFormed } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import { htmlTextWithOmissions } from "../text/html-text.js";

/** One read of a mailbox. Undefined when it fails or is still going when the signal fires. */
export function readInTime<T>(signal: AbortSignal, read: Promise<T>): Promise<T | undefined> {
  return Promise.race([
    bestEffort("read a mailbox for an email's card", read, signal),
    new Promise<undefined>((resolve) => {
      if (signal.aborted) resolve(undefined);
      else signal.addEventListener("abort", () => resolve(undefined), { once: true });
    }),
  ]);
}

/** Whether a mail tool adds the mailbox's signature; one whose schema is unknown may. */
export function addsSignature(
  key: string,
  args: Record<string, unknown>,
  schema: Record<string, unknown> | undefined,
): boolean {
  if (args[key] != null) return Boolean(args[key]);
  const property = isRecord(schema?.properties) ? schema.properties[key] : undefined;
  return !isRecord(property) || property.default === true;
}

/** What an email's own arguments say of its mailbox, before anything is read. */
export function statedMailboxFacts(
  descriptor: OutgoingDraftDescriptor,
  args: Record<string, unknown>,
  schema: ConnectorTool["inputSchema"] | undefined,
): MailboxFacts {
  if (descriptor.kind === "reply") return { answered: {} };
  if (descriptor.kind !== "email") return {};
  const { extras, preservedKeys } = descriptor;
  return {
    ...(extras?.signature
      ? { signature: addsSignature(extras.signature, args, schema) ? {} : null }
      : {}),
    ...(preservedKeys?.some((key) => typeof args[key] === "string") ? { answered: {} } : {}),
  };
}

const HTML_TAG = /<\/?(?:html|body|div|p|br|table|span|a)(?=[\s/>])[^>]*>/i;

/** A mailbox's text without its markup. Nothing in it runs or loads. */
export async function mailText(text: string, isHtml = HTML_TAG.test(text)): Promise<string> {
  const scanned = sliceWellFormed(text, MAX_SCANNED_LENGTH);
  return isHtml ? (await htmlTextWithOmissions(scanned, "img")).filteredText : scanned.trim();
}

const MAX_SCANNED_LENGTH = 200_000;

/** The facts as a card may hold them: others wrote this text, and it is shown as text only. */
export function shownEmailContext(facts: MailboxFacts, secrets: string[]): EmailContext {
  const text = (value: string | undefined, max: number) => {
    if (!value) return undefined;
    const shown = markHiddenCharacters(redactSecrets(value, secrets));
    return shown.length > max ? `${sliceWellFormed(shown, max - 1)}…` : shown;
  };
  const { from, signature, answered } = facts;
  const link = answered?.link;
  const date = Date.parse(answered?.date ?? "");
  return {
    from: text(from, 320),
    ...(signature ? { signature: { text: text(signature.text, 2_000) } } : {}),
    ...(answered
      ? {
          answered: {
            subject: text(answered.subject, 998),
            from: text(answered.from, 320),
            replyTo: text(answered.replyTo, 320),
            date: Number.isNaN(date) ? undefined : new Date(date).toISOString(),
            text: text(answered.text, 4_000),
            link:
              link &&
              link.length <= 2_048 &&
              URL.canParse(link) &&
              new URL(link).protocol === "https:" &&
              link === redactSecrets(link, secrets)
                ? link
                : undefined,
          },
        }
      : {}),
  };
}
