import { useLingui } from "@lingui/react/macro";
import { useOrderPicks } from "@rakazo/chat-ui/order-picks";
import type { AskOrder } from "@rakazo/contracts";
import type { PickedOrder } from "@rakazo/core";
import { orderRow } from "@rakazo/core";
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
  refused = false,
}: {
  order: AskOrder;
  picked?: PickedOrder;
  onPick?: (picked: PickedOrder) => void;
  disabled?: boolean;
  /** The last answer was refused. */
  refused?: boolean;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  // Only the person's own app reads their saved items; the message never holds them.
  const list = useQuery({ ...rpcQuery("vault/list", {}), enabled: Boolean(onPick) }, queryClient);
  useOrderPicks({ order, picked, onPick, refused, list });
  const row = (key: "card" | "shipTo", label: string) => {
    // A finished card keeps to the title, also while the list is cached.
    const found = orderRow((onPick && list.data) || [], order, key, picked);
    if (!found) return null;
    const { choices, value, title, pick } = found;
    return onPick && choices.length > 1 ? (
      <MenuPicker
        plain
        label={label}
        disabled={disabled}
        value={value}
        choices={choices.map((choice) => ({ key: choice.name, label: choice.label }))}
        onChange={(name) => onPick(pick(name))}
      />
    ) : (
      <ReceiptRow name={label} amount={title} />
    );
  };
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
      {row("shipTo", t`Ship to`)}
      {order.shipTo?.onPage === false && !picked.shipTo ? (
        <Text style={{ color: tokens.mutedForeground, ...typeScale.caption }}>
          {t`Address not found on the page`}
        </Text>
      ) : null}
      {row("card", t`Pay with`)}
    </View>
  );
}
