import { useLingui } from "@lingui/react/macro";
import { SAME_AS_VOICE, voiceListenerOptions, voiceListenerProblem } from "@rakazo/i18n/voice";
import { useQuery } from "@tanstack/react-query";
import { Text, View } from "react-native";
import { MenuPicker } from "../../components/ui/menu-picker";
import { errorText } from "../api/user-error";
import { useThemedStyles } from "../native/native";
import { queryClient, rpcQuery, useSave } from "../query/query";
import type { SettingsTarget } from "../query/settings-target";
import { createVoiceStyles } from "./voice-settings-styles";

/** Who turns speech into text. Voice settings reads the connections and status it shows. */
export function VoiceListenerPicker({
  target,
  disabled,
}: {
  target: SettingsTarget;
  disabled: boolean;
}) {
  const { t } = useLingui();
  const styles = useThemedStyles(createVoiceStyles);
  const { scope } = target;
  const spaceId = target.scope === "space" ? target.spaceId : undefined;
  const statusRead = rpcQuery("voice/status", { scope }, spaceId);
  const { data: status = null } = useQuery({ ...statusRead, enabled: false }, queryClient);
  const { data: credentials = [] } = useQuery(
    {
      ...rpcQuery("voice/credentials", { scope }, spaceId),
      enabled: false,
    },
    queryClient,
  );
  const choice = useSave({
    target,
    save: (listener: string | null, send) => send("voice/setVoice", { scope, listener }),
    write: (saved, _listener, set) => set(statusRead.queryKey, () => saved),
  });
  const options = voiceListenerOptions(status, credentials);
  if (!options.length) return null;
  const problem = choice.error
    ? errorText(choice.error, t`Could not save that choice`)
    : voiceListenerProblem(status);
  return (
    <>
      <View style={styles.group}>
        <MenuPicker
          label={t`Transcribe with`}
          disabled={disabled || choice.pending}
          choices={options.map(({ value, label }) => ({ key: value, label }))}
          value={status?.listener?.provider ?? SAME_AS_VOICE}
          onChange={(key) => choice.run(key === SAME_AS_VOICE ? null : key)}
        />
      </View>
      {problem ? <Text style={styles.error}>{problem}</Text> : null}
    </>
  );
}
