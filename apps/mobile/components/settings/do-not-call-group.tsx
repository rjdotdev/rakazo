import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import { displayPhoneNumber } from "@rakazo/core";
import { useState } from "react";
import { Alert } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { useResolvedAppearance } from "../../lib/native/native";
import { accountRpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { TextFieldDialog } from "../ui/name-dialog";
import { SettingsGroup, SettingsRow } from "./settings-group";

/** Numbers this account's bots must never call again, across every Space. */
export function DoNotCallSettingsGroup() {
  const { t } = useLingui();
  const colorScheme = useResolvedAppearance();
  const listRead = accountRpcQuery("phoneCalls/doNotCallList");
  const list = useScreenQuery(listRead);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const stale = [listRead.queryKey];

  const add = useSave({
    target: { scope: "account" },
    save: (number: string, send) => send("phoneCalls/doNotCallAdd", { number }),
    stale,
    onSaved: () => {
      setDialogOpen(false);
      setDraft("");
    },
  });

  const remove = useSave({
    target: { scope: "account" },
    save: (number: string, send) => send("phoneCalls/doNotCallRemove", { number }),
    stale,
    onFailed: (error) => Alert.alert(t`Could not remove number`, errorText(error)),
  });

  const entries = list.data ?? [];
  const addError = add.error ? errorText(add.error, t`Could not add number`) : null;

  return (
    <>
      <SettingsGroup accessibilityLabel={t`Do Not Call`} label={t`Do Not Call`}>
        {entries.map((entry) => {
          const shown = displayPhoneNumber(entry.number);
          const detail =
            entry.source === "callee_opt_out"
              ? t`Asked not to be called`
              : (entry.label ?? entry.reason ?? undefined);
          return (
            <MenuView
              key={entry.id}
              actions={[
                {
                  id: "remove",
                  title: t`Remove`,
                  image: "trash",
                  attributes: { destructive: true },
                },
              ]}
              colorScheme={colorScheme}
              onPressAction={() => remove.run(entry.number)}
              title={shown}
            >
              <SettingsRow
                accessible
                accessibilityRole="button"
                detail={detail}
                dimmed={remove.pending}
                title={
                  entry.label && entry.source === "callee_opt_out"
                    ? `${shown} (${entry.label})`
                    : shown
                }
              />
            </MenuView>
          );
        })}
        <SettingsRow
          accessibilityRole="button"
          disabled={add.pending}
          dimmed={add.pending}
          onPress={() => {
            add.reset();
            setDraft("");
            setDialogOpen(true);
          }}
          title={t`Add number`}
        />
      </SettingsGroup>
      {dialogOpen ? (
        <TextFieldDialog
          title={t`Add to Do Not Call`}
          label={t`Phone number`}
          submitLabel={t`Add`}
          value={draft}
          error={addError}
          saving={add.pending}
          input={{
            autoComplete: "tel",
            keyboardType: "phone-pad",
            maxLength: 40,
            placeholder: t`(800) 555-0199`,
          }}
          onChange={(value) => {
            if (add.error) add.reset();
            setDraft(value);
          }}
          onSubmit={(value) => add.run(value.trim())}
          onClose={() => {
            add.reset();
            setDialogOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
