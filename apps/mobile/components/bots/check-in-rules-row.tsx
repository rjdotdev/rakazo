import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { Alert } from "react-native";
import { botReadsIn } from "../../lib/bots/bot-setting";
import { useSave } from "../../lib/query/query";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";

/** Check-in rules are set from chat; this screen only clears them. */
export function CheckInRulesRow({
  botId,
  rules,
  canEdit,
  onFailed,
}: {
  botId: string;
  rules: Bot["checkInRules"];
  canEdit: boolean;
  onFailed: (error: Error) => void;
}) {
  const { t } = useLingui();
  const clear = useSave({
    save: async (_, send) => {
      const reads = botReadsIn(botId);
      await send("bots/update", { botId, checkInRules: null });
      reads.patch({ checkInRules: null });
      await reads.refresh();
    },
    onFailed,
  });
  if (!rules) return null;
  const blocked = clear.pending || !canEdit;
  return (
    <SettingsGroup>
      <SettingsRow
        accessibilityRole="button"
        destructive
        dimmed={blocked}
        onPress={
          blocked
            ? undefined
            : () =>
                Alert.alert(t`Clear check-in rules?`, undefined, [
                  { text: t`Cancel`, style: "cancel" },
                  { text: t`Clear`, style: "destructive", onPress: () => clear.run() },
                ])
        }
        title={t`Clear check-in rules`}
      />
    </SettingsGroup>
  );
}
