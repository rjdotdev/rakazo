import { useLingui } from "@lingui/react/macro";
import type { AskOrder } from "@rakazo/contracts";
import type { PickedOrder } from "@rakazo/core";
import { currentPicks, orderRow } from "@rakazo/core";
import { OptionSelect } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { useSpaceQueries } from "../../lib/query/query";

/** Where a payment card's order ships and what pays for it. With `onPick`, each can be changed. */
export function OrderRows({
  order,
  picked,
  onPick,
  disabled,
}: {
  order: AskOrder;
  picked: PickedOrder;
  onPick?: (picked: PickedOrder) => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  // Only the person's own app reads their saved items; the message never holds them.
  const { data = [] } = useQuery({
    ...queries.vault.list.queryOptions({ input: {} }),
    enabled: Boolean(onPick),
  });
  // An item saved again since it was picked is shown, and sent, as it is now.
  const current = currentPicks(data, order, picked);
  useEffect(() => {
    if (current !== picked) onPick?.(current);
  });
  const row = (key: "card" | "shipTo", label: string) => {
    // A finished card keeps to the title, also while the list is cached.
    const found = orderRow(onPick ? data : [], order, key, picked);
    if (!found) return null;
    const { choices, value, title, pick } = found;
    return (
      <div className="flex min-h-8 items-center justify-between gap-4">
        <span className="shrink-0 text-muted-foreground">{label}</span>
        {onPick && choices.length > 1 ? (
          <OptionSelect
            aria-label={label}
            wrap
            className="w-auto min-w-0"
            disabled={disabled}
            value={value}
            options={choices.map((choice) => ({ value: choice.name, label: choice.label }))}
            onValueChange={(name) => onPick(pick(name))}
          />
        ) : (
          <span className="min-w-0 break-words text-end">{title}</span>
        )}
      </div>
    );
  };
  return (
    <div className="mt-3 space-y-1 border-t border-border pt-2.5 text-body-lg">
      {row("shipTo", t`Ship to`)}
      {order.shipTo?.onPage === false && !picked.shipTo ? (
        <p className="text-body-sm text-muted-foreground">{t`Address not found on the page`}</p>
      ) : null}
      {row("card", t`Pay with`)}
    </div>
  );
}
