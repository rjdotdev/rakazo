import { Trans, useLingui } from "@lingui/react/macro";
import { useAnsweredEmail } from "@rakazo/chat-ui/outgoing-draft";
import type { EmailContext, MessageBlock } from "@rakazo/contracts";
import { replyRecipients, signatureText } from "@rakazo/i18n/outgoing-draft";
import { Button, buttonVariants, cn } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { useSpaceQueries } from "../../lib/query/query";

/** What a card's mailbox said, for its owner; for anyone else, only what the card itself says. */
export function useEmailContext({
  emailContext,
}: Extract<MessageBlock, { kind: "ask" }>): EmailContext | undefined {
  const { threads } = useSpaceQueries();
  const id = emailContext?.id;
  const { data } = useQuery({
    ...threads.emailContext.queryOptions({ input: { id: id ?? "" } }),
    enabled: Boolean(id),
    // It is written once, with the card.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnMount: true,
  });
  return data ?? emailContext;
}

/** What the mailbox adds to an email that keeps the full approval card. */
export function EmailContextDetails({ block }: { block: Extract<MessageBlock, { kind: "ask" }> }) {
  const context = useEmailContext(block);
  return (
    <>
      {context?.signature ? <EmailSignature signature={context.signature} /> : null}
      {context?.answered ? <AnsweredEmail answered={context.answered} /> : null}
    </>
  );
}

/** The email a reply answers, as the person's mailbox has it. */
export function AnsweredEmail({ answered }: { answered: NonNullable<EmailContext["answered"]> }) {
  const { i18n, t } = useLingui();
  const { subject, from, link } = answered;
  const recipients = replyRecipients(answered);
  const { expanded, toggle, quoted, sent } = useAnsweredEmail(answered, i18n.locale);
  const title = subject ? t`In reply to ${subject}` : t`In an existing conversation`;
  return (
    <div className="mt-3 min-w-0 space-y-1 border-s border-border ps-3 text-body-sm text-muted-foreground">
      {link ? (
        <a
          href={link}
          target="_blank"
          rel="noreferrer"
          className={cn(
            buttonVariants({ variant: "link", size: "sm" }),
            "h-auto max-w-full shrink justify-start border-0 px-0 text-start whitespace-normal",
          )}
        >
          <span className="min-w-0 break-words">{title}</span>
          <ArrowUpRight aria-hidden="true" className="size-3.5" />
        </a>
      ) : (
        <p className={subject ? "break-words font-medium text-foreground" : undefined}>{title}</p>
      )}
      {from ? <p className="break-words">{from}</p> : null}
      {sent ? <p>{sent}</p> : null}
      {recipients ? <p className="break-words">{recipients}</p> : null}
      {quoted ? (
        <p dir="auto" className="whitespace-pre-wrap break-words">
          {quoted.text}
        </p>
      ) : null}
      {quoted?.long ? (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto border-0 px-0"
          aria-expanded={expanded}
          onClick={toggle}
        >
          {expanded ? <Trans>See less</Trans> : <Trans>See more</Trans>}
        </Button>
      ) : null}
    </div>
  );
}

export function EmailSignature({
  signature,
  children,
}: {
  signature: EmailContext["signature"];
  children?: ReactNode;
}) {
  return (
    <div className="mt-3 min-w-0 text-body-sm text-muted-foreground">
      <p dir="auto" className="whitespace-pre-wrap break-words">
        {signatureText(signature)}
      </p>
      {children}
    </div>
  );
}
