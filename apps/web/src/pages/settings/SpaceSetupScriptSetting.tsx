import { useLingui } from "@lingui/react/macro";
import { COMPUTER_SETUP_SCRIPT_MAX_LENGTH } from "@rakazo/contracts";
import { setupScriptText } from "@rakazo/i18n/computer-usage";
import { Button, Textarea } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

export function SpaceSetupScriptSetting() {
  const { t } = useLingui();
  const id = useId();
  const text = setupScriptText();
  const read = useSpaceQueries().spaceSettings.setupScript.queryOptions();
  const { data, error, isFetching, refetch } = useQuery(read);
  const [draft, setDraft] = useState<string | null>(null);
  const change = useSave({
    stale: [read.queryKey],
    save: (script: string, rpc) => rpc.spaceSettings.setSetupScript({ script }),
    onSaved: () => setDraft(null),
    failed: text.failed,
  });
  if (data === undefined && error)
    return (
      <SettingsGroup>
        <SettingsRow
          label={text.label}
          control={
            <Button
              variant="secondary"
              size="sm"
              disabled={isFetching}
              onClick={() => void refetch()}
            >{t`Retry`}</Button>
          }
        >
          <Notice tone="error" className="mt-2">
            {errorText(error)}
          </Notice>
        </SettingsRow>
      </SettingsGroup>
    );
  if (!data) return null;
  const script = draft ?? data.script;
  return (
    <SettingsGroup>
      <SettingsRow
        label={text.label}
        labelFor={id}
        description={text.detail}
        control={
          <Button
            variant="secondary"
            size="sm"
            aria-label={t`Save setup script`}
            disabled={change.pending || script === data.script}
            onClick={() => change.run(script)}
          >{t`Save`}</Button>
        }
      >
        <Textarea
          id={id}
          aria-describedby={`${id}-description`}
          className="mt-2 max-h-96 font-mono"
          dir="ltr"
          spellCheck={false}
          autoCapitalize="none"
          maxLength={COMPUTER_SETUP_SCRIPT_MAX_LENGTH}
          value={script}
          disabled={change.pending}
          onChange={(event) => setDraft(event.target.value)}
        />
      </SettingsRow>
    </SettingsGroup>
  );
}
