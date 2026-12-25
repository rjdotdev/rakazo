import { useLingui } from "@lingui/react/macro";
import { eraseComputerError, eraseComputerWarning } from "@rakazo/i18n/computer-usage";
import type { ReactElement } from "react";
import { useState } from "react";
import { Alert } from "react-native";
import { selectedSpaceId } from "../../lib/api/api";
import { errorText } from "../../lib/api/user-error";
import { COMPUTER_LIFECYCLE_TIMEOUT_MS } from "../../lib/computers/computer";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { SettingsRow } from "../settings/settings-group";

/** Deletes everything on the bot's computer. Offered only to someone the server lets erase it. */
export function useComputerEraseRows(botId: string | undefined): ReactElement[] {
  const { t, i18n } = useLingui();
  // The bot's own Space, the one selected when its settings opened, whatever is selected later.
  const [spaceId] = useState(() => selectedSpaceId() ?? undefined);
  const read = rpcQuery("computer/status", { botId: botId ?? "" }, spaceId);
  const { data } = useScreenQuery(read, { enabled: Boolean(botId) });
  const erase = useSave({
    target: spaceId ? { scope: "space", spaceId } : undefined,
    save: (input: { botId: string; expectedComputerId: string }, send) =>
      send("computer/erase", input, { timeoutMs: COMPUTER_LIFECYCLE_TIMEOUT_MS }),
    stale: ({ botId }) => [
      read.queryKey,
      rpcQuery("computer/homeVersions", { botId }, spaceId).queryKey,
    ],
    onSaved: () => Alert.alert(t`Computer erased`),
    onFailed: (error) => Alert.alert(eraseComputerError(error)),
  });
  // The question names what the computer holds now, not what it held when the screen opened.
  const ask = useSave({
    target: spaceId ? { scope: "space", spaceId } : undefined,
    save: (botId: string, send) => send("computer/status", { botId }),
    write: (status, _, set) => set(read.queryKey, () => status),
    onSaved: ({ computerId, eraseBots }, botId) => {
      if (!computerId || !eraseBots) return Alert.alert(t`You can't erase this computer.`);
      Alert.alert(t`Erase computer?`, eraseComputerWarning(eraseBots, i18n.locale), [
        { text: t`Cancel`, style: "cancel" },
        {
          text: t`Erase`,
          style: "destructive",
          onPress: () => erase.run({ botId, expectedComputerId: computerId }),
        },
      ]);
    },
    onFailed: (error) => Alert.alert(errorText(error)),
  });

  if (!botId || !data?.computerId || !data.eraseBots) return [];
  const pending = ask.pending || erase.pending;

  return [
    <SettingsRow
      key="erase"
      accessibilityRole="button"
      accessibilityState={{ disabled: pending }}
      disabled={pending}
      dimmed={pending}
      destructive
      title={erase.pending ? t`Erasing…` : ask.pending ? t`Checking…` : t`Erase computer`}
      onPress={() => ask.run(botId)}
    />,
  ];
}
