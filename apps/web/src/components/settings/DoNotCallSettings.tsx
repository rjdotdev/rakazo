import { Trans, useLingui } from "@lingui/react/macro";
import { PHONE_DNC_MAX_LABEL_CHARS } from "@rakazo/contracts";
import { displayPhoneNumber } from "@rakazo/core";
import { Button, Field, FieldGroup, FieldLabel, FormActions, Input, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { errorText } from "../../lib/query/user-error";
import { Notice } from "../Notice";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/** Numbers this user's bots must never call again, across every Space. */
export function DoNotCallSettings() {
  return (
    <SpaceRpcProvider spaceId={null}>
      <DoNotCallList />
    </SpaceRpcProvider>
  );
}

function DoNotCallList() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const list = useQuery(queries.phoneCalls.doNotCallList.queryOptions());
  const numberId = useId();
  const labelId = useId();
  const [adding, setAdding] = useState(false);
  const [number, setNumber] = useState("");
  const [label, setLabel] = useState("");
  const stale = [queries.phoneCalls.doNotCallList.queryKey()];

  const add = useSave({
    save: (input: { number: string; label?: string }, rpc) => rpc.phoneCalls.doNotCallAdd(input),
    stale,
    onSaved: () => {
      setAdding(false);
      setNumber("");
      setLabel("");
    },
  });

  const remove = useSave({
    save: (target: string, rpc) => rpc.phoneCalls.doNotCallRemove({ number: target }),
    stale,
    onFailed: (error) => toast.error(errorText(error, t`Could not remove number`)),
  });

  const addError = add.error ? errorText(add.error, t`Could not add number`) : null;
  const entries = list.data ?? [];

  return (
    <SettingsGroup title={<Trans>Do Not Call</Trans>} data-testid="do-not-call">
      <SettingsRow
        label={<Trans>Numbers your bots must never call</Trans>}
        control={
          adding ? null : (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                add.reset();
                setAdding(true);
              }}
            >
              <Trans>Add number</Trans>
            </Button>
          )
        }
      >
        {adding ? (
          <form
            className="mt-2"
            onSubmit={(event) => {
              event.preventDefault();
              const trimmed = number.trim();
              if (!trimmed) return;
              add.run({ number: trimmed, label: label.trim() || undefined });
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={numberId}>
                  <Trans>Phone number</Trans>
                </FieldLabel>
                <Input
                  id={numberId}
                  type="tel"
                  autoComplete="off"
                  placeholder={t`(800) 555-0199`}
                  value={number}
                  maxLength={40}
                  autoFocus
                  disabled={add.pending}
                  onChange={(event) => {
                    if (add.error) add.reset();
                    setNumber(event.target.value);
                  }}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={labelId}>
                  <Trans>Label (optional)</Trans>
                </FieldLabel>
                <Input
                  id={labelId}
                  autoComplete="off"
                  placeholder={t`Business or person`}
                  value={label}
                  maxLength={PHONE_DNC_MAX_LABEL_CHARS}
                  disabled={add.pending}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </Field>
              {addError ? <Notice tone="error">{addError}</Notice> : null}
              <FormActions>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={add.pending}
                  onClick={() => {
                    add.reset();
                    setAdding(false);
                    setNumber("");
                    setLabel("");
                  }}
                >
                  <Trans>Cancel</Trans>
                </Button>
                <Button type="submit" size="sm" disabled={add.pending || !number.trim()}>
                  <Trans>Add</Trans>
                </Button>
              </FormActions>
            </FieldGroup>
          </form>
        ) : null}
      </SettingsRow>
      {list.error ? (
        <SettingsRow
          label={
            <Notice tone="error">
              {errorText(list.error, t`Could not load Do Not Call list`)}
            </Notice>
          }
        />
      ) : null}
      {entries.map((entry) => {
        const shown = displayPhoneNumber(entry.number);
        const detail =
          entry.source === "callee_opt_out" ? (
            <Trans>Asked not to be called</Trans>
          ) : entry.reason ? (
            entry.reason
          ) : undefined;
        return (
          <SettingsRow
            key={entry.id}
            label={
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="tabular-nums">{shown}</span>
                {entry.label ? (
                  <span className="truncate text-body-sm text-muted-foreground" dir="auto">
                    {entry.label}
                  </span>
                ) : null}
              </span>
            }
            description={detail}
            control={
              <Button
                variant="destructive-ghost"
                size="icon"
                aria-label={t`Remove ${shown}`}
                disabled={remove.pending}
                onClick={() => remove.run(entry.number)}
              >
                <Trash2 />
              </Button>
            }
          />
        );
      })}
    </SettingsGroup>
  );
}
