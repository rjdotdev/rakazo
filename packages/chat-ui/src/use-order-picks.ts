import type { AskOrder, BotSecretMetadata } from "@rakazo/contracts";
import type { PickedOrder } from "@rakazo/core";
import { currentPicks, orderRow } from "@rakazo/core";
import { useEffect } from "react";

/**
 * Keeps the card and address picked on a payment card as they are saved now. One saved again since
 * the list was read is refused, so the list is read again once an answer was `refused`. Returns what
 * a row of the card shows.
 */
export function useOrderPicks({
  order,
  picked,
  onPick,
  refused,
  list: { data = [], refetch },
}: {
  order: AskOrder;
  picked: PickedOrder;
  onPick?: (picked: PickedOrder) => void;
  refused: boolean;
  list: { data?: readonly BotSecretMetadata[]; refetch: () => Promise<unknown> };
}) {
  const current = currentPicks(data, order, picked);
  useEffect(() => {
    if (current !== picked) onPick?.(current);
  }, [current, picked, onPick]);
  useEffect(() => {
    if (refused) void refetch();
  }, [refused, refetch]);
  // A finished card keeps to the title, also while the list is cached.
  const items = onPick ? data : [];
  return (key: keyof PickedOrder, unnamed: string) => orderRow(items, order, key, picked, unnamed);
}
