import { useLingui } from "@lingui/react/macro";
import type { SettingsScope } from "@rakazo/contracts";
import { SAME_AS_VOICE, voiceListenerOptions, voiceListenerProblem } from "@rakazo/i18n/voice";
import { OptionSelect } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { Notice } from "../../components/Notice";
import { SettingsRow } from "../../components/settings/SettingsRows";
import { invalidateVoiceConsent } from "../../lib/calls/voice-consent";
import { useSave, useSpaceQueries } from "../../lib/query/query";

/** Who turns speech into text. Voice settings reads the connections and status it shows. */
export function VoiceListenerRow({ scope, disabled }: { scope: SettingsScope; disabled: boolean }) {
  const { t } = useLingui();
  const id = useId();
  const queries = useSpaceQueries();
  const read = { input: { scope }, enabled: false };
  const { data: status = null } = useQuery(queries.voice.status.queryOptions(read));
  const { data: credentials = [] } = useQuery(queries.voice.credentials.queryOptions(read));
  const choice = useSave({
    save: async (listener: string | null, rpc) => {
      const saved = await rpc.voice.setVoice({ scope, listener });
      invalidateVoiceConsent();
      return saved;
    },
    write: (saved, _listener, set) =>
      set(queries.voice.status.queryKey({ input: { scope } }), () => saved),
    failed: t`Could not save that choice`,
  });
  const options = voiceListenerOptions(status, credentials);
  const problem = voiceListenerProblem(status);
  if (!options.length) return null;
  return (
    <SettingsRow
      label={t`Transcribe with`}
      labelFor={id}
      control={
        <div className="w-56">
          <OptionSelect
            id={id}
            value={status?.listener?.provider ?? SAME_AS_VOICE}
            disabled={disabled || choice.pending}
            options={options}
            onValueChange={(next) => choice.run(next === SAME_AS_VOICE ? null : next)}
          />
        </div>
      }
    >
      {problem ? (
        <Notice tone="error" className="mt-3">
          {problem}
        </Notice>
      ) : null}
    </SettingsRow>
  );
}
