import { useLingui } from "@lingui/react/macro";
import type { AskOrder } from "@rakazo/contracts";
import type { OrderChoice, PickedOrder } from "@rakazo/core";
import { orderChoices, withCurrentChoice } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import { useQuery } from "@tanstack/react-query";
import { StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { queryClient, rpcQuery } from "../../lib/query/query";
import { MenuPicker } from "../ui/menu-picker";
import { ReceiptRow } from "./ask-receipt";

/** Where a payment card's order ships and what pays for it. With `onPick`, each can be changed. */
export function OrderRows({
  order,
  picked = {},
  onPick,
  disabled,
}: {
  order: AskOrder;
  picked?: PickedOrder;
  onPick?: (picked: PickedOrder) => void;
  disabled?: boolean;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  // Only the person's own app reads their saved items; the message never holds them.
  const { data = [] } = useQuery(
    { ...rpcQuery("vault/list", {}), enabled: Boolean(onPick) },
    queryClient,
  );
  const { card, shipTo } = order;
  const row = (
    label: string,
    current: { name: string; title: string },
    pick: OrderChoice | undefined,
    type: "card" | "contact",
    choose: (choice: OrderChoice) => void,
  ) => {
    const choices = withCurrentChoice(orderChoices(data, type, order.botId), current);
    return onPick && choices.length > 1 ? (
      <MenuPicker
        plain
        label={label}
        disabled={disabled}
        value={pick?.name ?? current.name}
        choices={choices.map((choice) => ({ key: choice.name, label: choice.label }))}
        onChange={(name) => {
          const choice = choices.find((entry) => entry.name === name);
          if (choice) choose(choice);
        }}
      />
    ) : (
      <ReceiptRow name={label} amount={current.title} />
    );
  };
  const moved = order.changed || (picked.shipTo && picked.shipTo.name !== shipTo?.name);
  return (
    <View
      style={{
        marginTop: 10,
        paddingTop: 10,
        gap: 6,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: tokens.border,
      }}
    >
      {shipTo
        ? row(t`Ship to`, shipTo, picked.shipTo, "contact", (choice) =>
            onPick?.({ ...picked, shipTo: choice }),
          )
        : null}
      {shipTo && !shipTo.onPage && !moved ? (
        <Text style={{ color: tokens.mutedForeground, ...typeScale.caption }}>
          {t`Address not found on the page`}
        </Text>
      ) : null}
      {card
        ? row(t`Pay with`, card, picked.card, "card", (choice) =>
            onPick?.({ ...picked, card: choice }),
          )
        : null}
    </View>
  );
}
