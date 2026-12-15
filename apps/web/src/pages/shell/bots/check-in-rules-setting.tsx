import { Trans } from "@lingui/react/macro";
import type { Bot } from "@rakazo/contracts";
import { Button } from "@rakazo/ui-web";
import { useEffect, useState } from "react";

/** Check-in rules are set from chat; this row only shows that some are set and clears them. */
export function CheckInRulesSetting({
  rules,
  disabled,
  onClear,
  onFailed,
}: {
  rules: Bot["checkInRules"];
  disabled: boolean;
  onClear: () => Promise<void>;
  onFailed: (error: unknown) => void;
}) {
  const [clearing, setClearing] = useState(false);
  const [cleared, setCleared] = useState(false);
  // Rules set again from chat show again.
  useEffect(() => {
    if (rules) setCleared(false);
  }, [rules]);
  if (!rules || cleared) return null;
  return (
    <div className="flex min-h-12 items-center justify-between gap-3 text-body">
      <span>
        <Trans>Check-in rules</Trans>
      </span>
      <Button
        variant="secondary"
        size="sm"
        disabled={disabled || clearing}
        onClick={async () => {
          setClearing(true);
          try {
            await onClear();
            setCleared(true);
          } catch (error) {
            onFailed(error);
          } finally {
            setClearing(false);
          }
        }}
      >
        <Trans>Clear</Trans>
      </Button>
    </div>
  );
}
