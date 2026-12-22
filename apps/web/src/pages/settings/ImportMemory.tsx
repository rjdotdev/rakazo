import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { messageTextFits, THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import { MEMORY_IMPORT_EXPORT_PROMPT, memoryImportMessage, newClientId } from "@rakazo/core";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldLabel,
  OptionSelect,
  Textarea,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { CopyButton } from "../../components/CopyButton";
import { SettingsGroup, SettingsListRow } from "../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId } from "../../lib/query/rpc";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";

/** Brings another assistant's notes in as an ordinary message that a bot saves to memory. */
export function ImportMemory(props: { onOpenBot?: (bot: Bot) => void }) {
  // Settings binds Memory to the default Space; bots are the shown Space's.
  return (
    <SpaceRpcProvider spaceId={selectedSpaceId()}>
      <ImportMemoryRow {...props} />
    </SpaceRpcProvider>
  );
}

function ImportMemoryRow({ onOpenBot }: { onOpenBot?: (bot: Bot) => void }) {
  const { t, i18n } = useLingui();
  const bots = useQuery(useSpaceQueries().bots.list.queryOptions()).data;
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState("");
  const [botId, setBotId] = useState<string>();
  const id = useId();
  // A retry of the same message keeps its nonce, so it is never delivered twice.
  const sent = useRef<{ key: string; nonce: string }>(undefined);
  const bot = bots?.find((entry) => entry.id === botId) ?? bots?.[0];
  const text = memoryImportMessage(reply);
  const fits = messageTextFits(text);
  const limit = new Intl.NumberFormat(i18n.locale).format(THREAD_MESSAGE_TEXT_MAX_LENGTH);
  const send = useSave({
    save: async (target: Bot, rpc) => {
      const key = `${target.id}\n${text}`;
      if (sent.current?.key !== key) sent.current = { key, nonce: newClientId() };
      await rpc.threads.send({ botId: target.id, text, clientNonce: sent.current.nonce });
    },
    onSaved: (_, target) => onOpenBot?.(target),
    failed: t`Failed to send message`,
    closesScreen: true,
  });

  if (!bot) return null;
  return (
    <>
      <SettingsGroup>
        <SettingsListRow label={t`Import memory`} onClick={() => setOpen(true)} />
      </SettingsGroup>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              <Trans>Import memory</Trans>
            </DialogTitle>
          </DialogHeader>
          <CopyButton
            variant="secondary"
            className="justify-self-start"
            text={MEMORY_IMPORT_EXPORT_PROMPT}
            label={t`Copy prompt`}
          />
          <Field>
            <FieldLabel htmlFor={id}>
              <Trans>Reply from the other assistant</Trans>
            </FieldLabel>
            <Textarea
              id={id}
              className="max-h-64 min-h-32"
              value={reply}
              aria-invalid={!fits}
              onChange={(event) => setReply(event.target.value)}
            />
            {fits ? null : <FieldError>{t`Messages can be up to ${limit} characters.`}</FieldError>}
          </Field>
          {bots && bots.length > 1 ? (
            <Field>
              <FieldLabel id={`${id}-bot`}>
                <Trans>Bot</Trans>
              </FieldLabel>
              <OptionSelect
                aria-labelledby={`${id}-bot`}
                value={bot.id}
                options={bots.map((entry) => ({ value: entry.id, label: entry.name }))}
                onValueChange={setBotId}
              />
            </Field>
          ) : null}
          <DialogFooter>
            <Button disabled={!reply.trim() || !fits || send.pending} onClick={() => send.run(bot)}>
              <Trans>Add to memory</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
