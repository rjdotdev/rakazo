import { Trans, useLingui } from "@lingui/react/macro";
import type { ConversationMode, SpaceMember } from "@rakazo/contracts";
import { accountDisplay } from "@rakazo/core";
import { Field, FieldLabel, OptionSelect, toast } from "@rakazo/ui-web";
import { useId, useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { useSave, useSpaceQueries } from "../../../lib/query/query";

export function TransferBotDialog({
  bot,
  members,
  onClose,
}: {
  bot: { id: string; name: string; conversationMode?: ConversationMode | null };
  members: readonly SpaceMember[];
  onClose: () => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const id = useId();
  const [userId, setUserId] = useState<string | null>(null);
  const transfer = useSave({
    save: (to: string, rpc) => rpc.bots.transferOwnership({ botId: bot.id, userId: to }),
    stale: [queries.bots.list.key(), queries.bots.get.key()],
    failed: t`Could not transfer this bot`,
    onSaved: () => {
      toast.success(t`Transferred`);
      onClose();
    },
    closesScreen: true,
  });

  return (
    <ConfirmDialog
      onCancel={onClose}
      title={<Trans>Transfer {bot.name}</Trans>}
      description={
        bot.conversationMode === "private" ? (
          <Trans>
            Its mail, files and the sites it's signed in to go to the new owner. Everyone keeps
            their private chat with it, its owner too, whose routines there are paused. Its webhook
            key stops working.
          </Trans>
        ) : (
          <Trans>
            Its chat, mail, files and the sites it's signed in to go to the new owner, along with
            its owner's routines on it, paused. Its webhook key and the owner's chat app links stop
            working.
          </Trans>
        )
      }
      variant="default"
      confirmLabel={<Trans>Transfer</Trans>}
      confirmDisabled={!userId}
      busy={transfer.pending}
      onConfirm={() => {
        if (userId) transfer.run(userId);
      }}
    >
      <Field>
        <FieldLabel htmlFor={id}>
          <Trans>New owner</Trans>
        </FieldLabel>
        <OptionSelect
          id={id}
          value={userId}
          placeholder={t`Choose a member`}
          options={members.map((member) => ({
            value: member.userId,
            label: accountDisplay(member, member.email).label,
          }))}
          onValueChange={setUserId}
        />
      </Field>
    </ConfirmDialog>
  );
}
