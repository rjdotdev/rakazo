import { useLingui } from "@lingui/react/macro";
import { setupScriptSaveError, setupScriptText } from "@rakazo/i18n/computer-usage";
import { Button, Textarea, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Notice } from "../../components/Notice";
import { SettingsGroup, SettingsRow } from "../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

export function SpaceSetupScriptSetting({
  onBusyChange,
  onUnsavedChange,
}: {
  onBusyChange: (busy: boolean) => void;
  onUnsavedChange?: (unsaved: boolean) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const text = setupScriptText();
  const read = useSpaceQueries().spaceSettings.setupScript.queryOptions();
  const { data, error, isFetching, refetch } = useQuery(read);
  const box = useRef<HTMLTextAreaElement>(null);
  // Null while the box shows what is saved, so a refresh replaces only unedited text.
  const [draft, setDraft] = useState<string | null>(null);
  const change = useSave({
    stale: [read.queryKey],
    save: (script: string, rpc) => rpc.spaceSettings.setSetupScript({ script }),
    onSaved: () => setDraft(null),
    onFailed: (error, script) => toast.error(setupScriptSaveError(error, script)),
  });
  const { pending } = change;
  const script = draft ?? data?.script ?? "";
  const unsaved = Boolean(data) && script !== data?.script;
  useEffect(() => {
    if (!unsaved) return;
    onUnsavedChange?.(true);
    return () => onUnsavedChange?.(false);
  }, [unsaved, onUnsavedChange]);
  useEffect(() => {
    if (!pending) return;
    onBusyChange(true);
    return () => {
      onBusyChange(false);
      // Saving disables the focused control. Browsers drop its focus or leave it there; anywhere
      // else, the person has moved on.
      const focused = document.activeElement;
      if (!focused || focused.matches("body, :disabled"))
        box.current?.focus({ preventScroll: true });
    };
  }, [pending, onBusyChange]);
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
  return (
    <SettingsGroup>
      <SettingsRow label={text.label} labelFor={id} description={text.detail}>
        <Textarea
          ref={box}
          id={id}
          aria-describedby={`${id}-description`}
          className="mt-2 max-h-96 font-mono"
          dir="ltr"
          spellCheck={false}
          autoCapitalize="none"
          value={script}
          disabled={pending}
          onChange={(event) =>
            setDraft(event.target.value === data.script ? null : event.target.value)
          }
        />
        <div className="mt-2 flex justify-end">
          <Button
            variant="secondary"
            size="sm"
            aria-label={t`Save setup script`}
            disabled={pending || !unsaved}
            onClick={() => change.run(script)}
          >{t`Save`}</Button>
        </div>
      </SettingsRow>
    </SettingsGroup>
  );
}
