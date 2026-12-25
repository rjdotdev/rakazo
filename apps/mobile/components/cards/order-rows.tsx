import { useLingui } from "@lingui/react/macro";
import { useOrderPicks } from "@rakazo/chat-ui/order-picks";
import type { AskOrder } from "@rakazo/contracts";
import type { PickedOrder } from "@rakazo/core";
import { orderCanChange } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import { useQuery } from "@tanstack/react-query";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { queryClient, rpcQuery } from "../../lib/query/query";
import { NativeSymbol } from "../native/native-symbol";
import { LoadFailure } from "../ui/load-failure";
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
  /** `refreshed` when only what was already picked was read again. */
  onPick?: (picked: PickedOrder, refreshed?: boolean) => void;
  disabled?: boolean;
  /** The last answer was refused. */
  refused?: boolean;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  // Only the person's own app reads their saved items; the message never holds them.
  const enabled = Boolean(onPick) && orderCanChange(order);
  const list = useQuery({ ...rpcQuery("vault/list", {}), enabled }, queryClient);
  const { rowOf, loading, failed } = useOrderPicks({ order, picked, onPick, refused, list });
  const row = (key: "card" | "shipTo", label: string) => {
    const found = rowOf(key, t`Not named by the bot`);
    if (!found) return null;
    const { choices, value, title, pick } = found;
    // As tall as the menu that takes its place, so nothing moves under a finger.
    if (loading && choices.length)
      return (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 }}>
          <View style={{ flex: 1 }}>
            <ReceiptRow wrap name={label} amount={title} />
          </View>
          <ActivityIndicator
            size="small"
            color={tokens.mutedForeground}
            accessibilityLabel={t`Loading…`}
          />
        </View>
      );
    return onPick && choices.length > 1 ? (
      <MenuPicker
        plain
        wrap
        label={label}
        disabled={disabled}
        value={value}
        choices={choices.map((choice) => ({ key: choice.name, label: choice.label }))}
        onChange={(name) => onPick(pick(name))}
      />
    ) : (
      <ReceiptRow wrap name={label} amount={title} />
    );
  };
  return (
    <View
      style={{
        marginTop: 10,
        paddingTop: 10,
        gap: 10,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: tokens.border,
      }}
    >
      {row("shipTo", t`Ship to`)}
      {order.shipTo?.onPage === false && !picked.shipTo ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-end" }}>
          <NativeSymbol
            ios="exclamationmark.triangle.fill"
            android="warning"
            size={14}
            color={tokens.warning}
          />
          <Text style={{ flexShrink: 1, color: tokens.warning, ...typeScale.secondary }}>
            {t`Address not found on the page`}
          </Text>
        </View>
      ) : null}
      {row("card", t`Pay with`)}
      {failed ? (
        <LoadFailure
          message={t`Could not load your saved cards and addresses.`}
          actionLabel={t`Try again`}
          onRetry={() => void list.refetch()}
        />
      ) : null}
    </View>
  );
}
