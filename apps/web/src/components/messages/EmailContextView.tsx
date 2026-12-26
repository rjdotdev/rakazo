import { Trans, useLingui } from "@lingui/react/macro";
import type { EmailContext } from "@rakazo/contracts";
import { answeredEmailText } from "@rakazo/core";
import { Button, buttonVariants, cn } from "@rakazo/ui-web";
import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";

/** The email a reply answers, as the person's mailbox has it. */
export function AnsweredEmail({ answered }: { answered: NonNullable<EmailContext["answered"]> }) {
  const { i18n, t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const { subject, from, replyTo, date, link } = answered;
  const quoted = answered.text ? answeredEmailText(answered.text, expanded) : undefined;
  const sent = date
    ? new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(date),
      )
    : undefined;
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
      {from || sent ? (
        <p className="break-words">{[from, sent].filter(Boolean).join(" · ")}</p>
      ) : null}
      {replyTo ? <p className="break-words">{t`Replies go to ${replyTo}`}</p> : null}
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
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <Trans>See less</Trans> : <Trans>See more</Trans>}
        </Button>
      ) : null}
    </div>
  );
}

/** The signature the mailbox adds, or that it adds one when its text could not be read. */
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
        {signature?.text ?? <Trans>Your Gmail signature will be added</Trans>}
      </p>
      {children}
    </div>
  );
}
