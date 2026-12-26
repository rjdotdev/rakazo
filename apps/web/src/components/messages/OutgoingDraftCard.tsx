import { Trans, useLingui } from "@lingui/react/macro";
import { useOutgoingDraft } from "@rakazo/chat-ui/outgoing-draft";
import type { MessageBlock } from "@rakazo/contracts";
import { formatFileSize } from "@rakazo/core";
import {
  outgoingDraftFailure,
  outgoingDraftStatus,
  outgoingDraftText,
} from "@rakazo/i18n/outgoing-draft";
import {
  Button,
  buttonVariants,
  cn,
  Input,
  Label,
  Spinner,
  Textarea,
  toast,
  writeClipboard,
} from "@rakazo/ui-web";
import { ArrowUpRight, Copy, Globe, Mail, MessageSquare, Paperclip } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useSave } from "../../lib/query/query";
import type { RpcClient } from "../../lib/query/rpc";
import { Notice } from "../Notice";
import { ChatCard, ChatCardActions, ChatCardHeader } from "./ChatCard";
import { ChatCardStatus } from "./ChatCardStatus";
import { AnsweredEmail, EmailSignature, useEmailContext } from "./EmailContextView";

export { EmailContextDetails } from "./EmailContextView";

const inlineField =
  "rounded-sm border-transparent px-0 py-0 shadow-none disabled:bg-transparent dark:bg-transparent dark:disabled:bg-transparent";

export function OutgoingDraftCard({
  block,
  onAnswer,
  canAnswer,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  onAnswer: (answer: string, rpc: RpcClient) => Promise<unknown>;
  canAnswer: boolean;
}) {
  const { i18n, t } = useLingui();
  const answer = useSave({ save: onAnswer });
  const emailContext = useEmailContext(block);
  const { draft, values, extras, status, shown, isEmail, isPost, isReply, open, ...edit } =
    useOutgoingDraft(block, canAnswer, answer, emailContext);
  const { setValues, submission } = edit;
  const message = useRef<HTMLTextAreaElement>(null);
  const toLabel = t`To`;
  const Icon = isEmail ? Mail : isPost ? Globe : MessageSquare;
  const [copying, setCopying] = useState(false);
  async function copyDraft() {
    if (values.kind !== "email" || copying) return;
    setCopying(true);
    try {
      if (await writeClipboard(outgoingDraftText(values, extras))) toast.success(t`Draft copied`);
      else toast.error(t`Couldn’t copy the draft`);
    } finally {
      setCopying(false);
    }
  }

  return (
    <ChatCard data-testid="outgoing-draft-card" size={isEmail ? "lg" : "xl"}>
      <ChatCardHeader
        icon={<Icon aria-hidden="true" className="size-4 shrink-0" />}
        label={isReply ? t`${draft.source} reply` : t`${draft.source} draft`}
        action={
          isPost && draft.replyLink ? (
            <a
              href={draft.replyLink}
              target="_blank"
              rel="noreferrer"
              className={`${buttonVariants({ variant: "ghost", size: "xs" })} -me-2 font-normal text-muted-foreground hover:text-foreground`}
            >
              <Trans>View post</Trans>
              <ArrowUpRight aria-hidden="true" className="size-3.5" />
            </a>
          ) : null
        }
      />
      {open && edit.reason ? (
        <p className="mt-3 whitespace-pre-wrap break-words border-s-2 border-warning ps-3 text-body-sm">
          {edit.reason}
        </p>
      ) : null}
      {emailContext?.answered ? <AnsweredEmail answered={emailContext.answered} /> : null}
      <fieldset disabled={answer.pending} className="mt-3 min-w-0">
        {shown.kind === "email" && draft.keys.subject ? (
          open && values.kind === "email" ? (
            <Input
              aria-label={t`Subject`}
              placeholder={t`Subject`}
              className={`${inlineField} mb-1 font-semibold text-heading3 md:text-heading3`}
              value={values.subject}
              onChange={(event) => setValues({ ...values, subject: event.target.value })}
            />
          ) : shown.subject ? (
            <p className="mb-1 break-words py-1 text-body-lg font-semibold">{shown.subject}</p>
          ) : null
        ) : null}
        {emailContext?.from ? (
          <AddressRow label={t`From`} open={open} isEmail value={emailContext.from} />
        ) : null}
        {shown.kind === "post" || values.kind === "post" ? null : (
          <AddressRow
            label={toLabel}
            open={open}
            isEmail={isEmail}
            value={open ? values.to : shown.to}
            onChange={(to) => setValues({ ...values, to })}
          />
        )}
        {edit.copies.map(({ key, ...copy }) => (
          <AddressRow
            key={key}
            label={key === "cc" ? t`Cc` : t`Bcc`}
            open={open}
            isEmail
            {...copy}
          />
        ))}
        <div className={isEmail ? "mt-3" : "mt-1"}>
          {open ? (
            <Textarea
              ref={message}
              aria-label={t`Message`}
              placeholder={t`Message`}
              rows={isPost ? 1 : 3}
              className={`${inlineField} ${isPost ? "field-sizing-content min-h-6" : "min-h-20"} resize-none leading-relaxed`}
              value={values.body}
              onChange={(event) => setValues({ ...values, body: event.target.value })}
            />
          ) : (
            <p className="whitespace-pre-wrap break-words text-body leading-relaxed">
              {shown.body}
            </p>
          )}
        </div>
        {edit.showsSignature ? (
          <EmailSignature signature={emailContext?.signature}>
            {open ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                className="underline underline-offset-4"
                onClick={() => {
                  edit.removeSignature();
                  message.current?.focus();
                }}
              >
                <Trans>Remove signature</Trans>
              </Button>
            ) : null}
          </EmailSignature>
        ) : null}
        {draft.files ? (
          <ul aria-label={t`Attachments`} className="mt-3 space-y-1.5 border-t border-border pt-3">
            {draft.files.map((file, index) => (
              <li
                key={`${index}:${file.hash}`}
                className="flex min-w-0 items-center gap-2 text-body-sm"
              >
                <Paperclip aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 break-words">{file.name}</span>
                <span className="ms-auto shrink-0 text-muted-foreground">
                  {formatFileSize(file.size, i18n.locale)}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </fieldset>
      {open ? (
        <ChatCardActions className="justify-end">
          {isEmail ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ms-2.5 me-auto text-muted-foreground"
              disabled={answer.pending || copying}
              onClick={() => void copyDraft()}
            >
              <Copy aria-hidden="true" data-icon="inline-start" />
              <Trans>Copy</Trans>
            </Button>
          ) : null}
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              className="text-muted-foreground"
              disabled={answer.pending}
              onClick={() => answer.run("deny")}
            >
              <Trans>Discard</Trans>
            </Button>
            <Button
              type="button"
              disabled={answer.pending || !submission}
              onClick={() => submission && answer.run(submission)}
            >
              {edit.sending ? (
                <>
                  <Spinner data-icon="inline-start" />
                  <Trans>Sending…</Trans>
                </>
              ) : isPost ? (
                <Trans>Post</Trans>
              ) : (
                <Trans>Send</Trans>
              )}
            </Button>
          </div>
        </ChatCardActions>
      ) : (
        <ChatCardStatus checked={status === "approved"}>
          {outgoingDraftStatus(status, block.answer)}
        </ChatCardStatus>
      )}
      {answer.error ? (
        <Notice tone="error" className="mt-3">
          {outgoingDraftFailure(answer.error, isEmail, answer.input)}
        </Notice>
      ) : null}
    </ChatCard>
  );
}

function AddressRow({
  label,
  open,
  isEmail,
  value,
  invalid,
  onChange,
}: {
  label: string;
  open?: boolean;
  isEmail: boolean;
  value: string;
  invalid?: boolean;
  onChange?: (value: string) => void;
}) {
  const id = useId();
  const editable = open && onChange;
  return (
    <div
      className={cn(
        "flex min-w-0 items-baseline gap-x-3 border-b border-border pb-2 not-first:pt-2",
        !editable && "flex-wrap",
      )}
    >
      {editable ? (
        <Label htmlFor={id} className="shrink-0 text-body-sm font-normal text-muted-foreground">
          {label}
        </Label>
      ) : (
        <span className="shrink-0 text-body-sm text-muted-foreground">{label}</span>
      )}
      {editable ? (
        <Textarea
          id={id}
          rows={1}
          inputMode={isEmail ? "email" : "text"}
          spellCheck={false}
          autoCapitalize="none"
          aria-invalid={invalid || undefined}
          className={`${inlineField} min-h-0 resize-none break-words`}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        // off-scale: 16px below md, like the text fields in the rows beside it.
        <p className={`min-w-0 break-words ${open ? "text-[16px]/6 md:text-body" : "text-body"}`}>
          {value}
        </p>
      )}
    </div>
  );
}
