import type { AskOrder, BotSecretMetadata } from "@rakazo/contracts";
import type { PickedOrder } from "@rakazo/core";
import { currentPicks, orderRow } from "@rakazo/core";
import { useEffect } from "react";

/**
 * Keeps the card and address picked on a payment card as they are saved now. One saved again since
 * the list was read is refused, so the list is read again once an answer was `refused`. Returns what
 * a row of the card shows, and whether the saved items are still loading or could not be read.
 */
export function useOrderPicks({
  order,
  picked,
  onPick,
  refused,
  list: { data, isFetching, isError, refetch },
}: {
  order: AskOrder;
  picked: PickedOrder;
  /** `refreshed` when only what the person already picked was read again. */
  onPick?: (picked: PickedOrder, refreshed?: boolean) => void;
  refused: boolean;
  list: {
    data?: readonly BotSecretMetadata[];
    isFetching: boolean;
    isError: boolean;
    refetch: () => Promise<unknown>;
  };
}) {
  // A finished card keeps to the title, also while the list is cached.
  const items = (onPick && data) || [];
  const current = data ? currentPicks(data, order, picked, refused) : picked;
  useEffect(() => {
    if (current !== picked) onPick?.(current, true);
  }, [current, picked, onPick]);
  useEffect(() => {
    if (refused) void refetch();
  }, [refused, refetch]);
  const failed = !data && isError && !isFetching;
  return {
    rowOf: (key: keyof PickedOrder, unnamed: string) =>
      orderRow(items, order, key, picked, unnamed),
    loading: Boolean(onPick) && !data && !failed,
    failed,
  };
}
