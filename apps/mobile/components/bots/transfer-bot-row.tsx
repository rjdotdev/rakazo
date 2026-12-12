import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { botTransferRecipients, memberLimits } from "@rakazo/contracts";
import { accountDisplay } from "@rakazo/core";
import { useRouter } from "expo-router";
import { Alert, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { botReadsIn } from "../../lib/bots/bot-setting";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { SettingsRow } from "../settings/settings-group";
import { MenuPickerMenu } from "../ui/menu-picker";

/** The screen closes once the bot moves, since it may no longer be theirs to change. */
export function TransferBotRow({
  bot,
  viewerId,
  disabled,
  onFailed,
}: {
  bot: Bot | null;
  viewerId: string | undefined;
  disabled: boolean;
  onFailed: (message: string | null) => void;
}) {
  const { t } = useLingui();
  const router = useRouter();
  const allowed = Boolean(bot?.canChangeConversationMode) && !bot?.archivedAt;
  const membersQuery = useScreenQuery(
    rpcQuery("spaces/members/list", { spaceId: bot?.spaceId ?? "" }, bot?.spaceId),
    { enabled: allowed, onForeground: false },
  );
  const policyQuery = useScreenQuery(rpcQuery("spacePolicy/get", undefined, bot?.spaceId), {
    enabled: allowed,
    onForeground: false,
  });
  // Nobody is offered until the Space's rules load: they may bar some members.
  const recipients =
    policyQuery.data && viewerId
      ? botTransferRecipients(membersQuery.data?.members ?? [], {
          ownerId: bot?.ownerId,
          viewerId,
          botsLocked: memberLimits(policyQuery.data).botsLocked,
        })
      : [];
  const transfer = useSave({
    save: async (userId: string, send) => {
      if (!bot) return;
      await send("bots/transferOwnership", { botId: bot.id, userId });
      await botReadsIn(bot.id).refresh();
    },
    onSaved: () => router.back(),
    onFailed: (failure) => onFailed(errorText(failure, t`Could not transfer this bot`)),
    closesScreen: true,
  });
  if (!bot || !allowed || recipients.length === 0) return null;

  function confirm(userId: string) {
    const member = recipients.find((candidate) => candidate.userId === userId);
    if (!bot || !member) return;
    const name = accountDisplay(member, member.email).label;
    Alert.alert(
      t`Transfer to ${name}?`,
      bot.conversationMode === "private"
        ? t`Its mail, files and the sites it's signed in to go to the new owner. Everyone keeps their private chat with it, its owner too, whose routines there are paused. Its webhook key stops working.`
        : t`Its chat, mail, files and the sites it's signed in to go to the new owner, along with its owner's routines on it, paused. Its webhook key and the owner's chat app links stop working.`,
      [
        { text: t`Cancel`, style: "cancel" },
        {
          text: t`Transfer`,
          onPress: () => {
            onFailed(null);
            transfer.run(userId);
          },
        },
      ],
    );
  }

  return (
    <MenuPickerMenu
      label={t`New owner`}
      value=""
      disabled={disabled || transfer.pending}
      choices={recipients.map((member) => ({
        key: member.userId,
        label: accountDisplay(member, member.email).label,
      }))}
      onChange={confirm}
    >
      <View>
        <SettingsRow accessibilityRole="button" title={t`Transfer ownership`} />
      </View>
    </MenuPickerMenu>
  );
}
