import { useLingui } from "@lingui/react/macro";
import type { AskOrder } from "@rakazo/contracts";
import type { OrderChoice, PickedOrder } from "@rakazo/core";
import { orderChoices, withCurrentChoice } from "@rakazo/core";
import { OptionSelect } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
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
  const { card, shipTo } = order;
  const row = (
    label: string,
    current: { name: string; title: string },
    pick: OrderChoice | undefined,
    type: "card" | "contact",
    choose: (choice: OrderChoice) => void,
  ) => {
    const choices = withCurrentChoice(orderChoices(data, type, order.botId), current);
    return (
      <div className="flex min-h-8 items-center justify-between gap-4">
        <span className="shrink-0 text-muted-foreground">{label}</span>
        {onPick && choices.length > 1 ? (
          <OptionSelect
            aria-label={label}
            className="w-auto min-w-0"
            disabled={disabled}
            value={pick?.name ?? current.name}
            options={choices.map((choice) => ({ value: choice.name, label: choice.label }))}
            onValueChange={(name) => {
              const choice = choices.find((entry) => entry.name === name);
              if (choice) choose(choice);
            }}
          />
        ) : (
          <span className="min-w-0 break-words text-end">{pick?.label ?? current.title}</span>
        )}
      </div>
    );
  };
  const moved = order.changed || (picked.shipTo && picked.shipTo.name !== shipTo?.name);
  return (
    <div
      data-testid="ask-order"
      className="mt-3 space-y-1 border-t border-border pt-2.5 text-body-lg"
    >
      {shipTo
        ? row(t`Ship to`, shipTo, picked.shipTo, "contact", (choice) =>
            onPick?.({ ...picked, shipTo: choice }),
          )
        : null}
      {shipTo && !shipTo.onPage && !moved ? (
        <p className="text-body-sm text-muted-foreground">{t`Address not found on the page`}</p>
      ) : null}
      {card
        ? row(t`Pay with`, card, picked.card, "card", (choice) =>
            onPick?.({ ...picked, card: choice }),
          )
        : null}
    </div>
  );
}
