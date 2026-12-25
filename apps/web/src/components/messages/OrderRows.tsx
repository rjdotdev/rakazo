import { Trans, useLingui } from "@lingui/react/macro";
import { useOrderPicks } from "@rakazo/chat-ui/order-picks";
import type { AskOrder } from "@rakazo/contracts";
import type { PickedOrder } from "@rakazo/core";
import { orderCanChange } from "@rakazo/core";
import { Button, OptionSelect, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useSpaceQueries } from "../../lib/query/query";
import { Notice } from "../Notice";

/** Where a payment card's order ships and what pays for it. With `onPick`, each can be changed. */
export function OrderRows({
  order,
  picked,
  onPick,
  disabled,
  refused = false,
}: {
  order: AskOrder;
  picked: PickedOrder;
  /** `refreshed` when only what was already picked was read again. */
  onPick?: (picked: PickedOrder, refreshed?: boolean) => void;
  disabled?: boolean;
  /** The last answer was refused. */
  refused?: boolean;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  // Only the person's own app reads their saved items; the message never holds them.
  const list = useQuery({
    ...queries.vault.list.queryOptions({ input: {} }),
    enabled: Boolean(onPick) && orderCanChange(order),
  });
  const { rowOf, loading, failed } = useOrderPicks({ order, picked, onPick, refused, list });
  const row = (key: "card" | "shipTo", label: string) => {
    const found = rowOf(key, t`Not named by the bot`);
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
          <span className="flex min-w-0 items-center gap-2 break-words text-end">
            <span className="min-w-0">{title}</span>
            {loading && choices.length ? (
              <Spinner className="size-3.5 shrink-0 text-muted-foreground" />
            ) : null}
          </span>
        )}
      </div>
    );
  };
  return (
    <div className="mt-3 space-y-2.5 border-t border-border pt-2.5 text-body-lg">
      {row("shipTo", t`Ship to`)}
      {order.shipTo?.onPage === false && !picked.shipTo ? (
        <Notice tone="warning" className="ms-auto w-fit">
          {t`Address not found on the page`}
        </Notice>
      ) : null}
      {row("card", t`Pay with`)}
      {failed ? (
        <Notice tone="error">
          <Trans>Could not load your saved cards and addresses.</Trans>{" "}
          <Button type="button" variant="text" onClick={() => void list.refetch()}>
            <Trans>Try again</Trans>
          </Button>
        </Notice>
      ) : null}
    </div>
  );
}
