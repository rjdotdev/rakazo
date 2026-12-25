import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { AskReceipt } from "@rakazo/contracts";
import { receiptParts } from "@rakazo/core";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";

export function ReceiptRow({
  name,
  amount,
  strong,
  wrap = false,
}: {
  name: string;
  amount: string;
  strong?: boolean;
  /** Wraps a long amount and keeps the name whole, for a short name with a long value. */
  wrap?: boolean;
}) {
  const tokens = useMobileTokens();
  const style = {
    color: tokens.foreground,
    ...typeScale.secondary,
    ...(strong ? { fontWeight: fontWeight.medium } : {}),
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 16 }}>
      <Text style={[style, { flexShrink: wrap ? 0 : 1 }]}>{name}</Text>
      <Text
        style={[
          style,
          { marginStart: "auto", fontVariant: ["tabular-nums"] },
          wrap && { flexShrink: 1, textAlign: "right" },
        ]}
      >
        {amount}
      </Text>
    </View>
  );
}

/** A payment's order as the page shows it: its lines, then what is paid, then where it came from. */
export function AskReceiptView({ receipt }: { receipt: AskReceipt }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { button, more, amount, total } = receipt;
  const { first, last } = receiptParts(receipt, [t`Total`, t`On the button`]);
  const lines = first.length > 0 || last.length > 0 || Boolean(more) || Boolean(total);
  return (
    <View style={{ marginTop: 10, gap: 10 }}>
      {lines ? (
        <View
          style={{
            gap: 4,
            paddingBottom: 10,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: tokens.border,
          }}
        >
          {/* Page lines can repeat, so their place is their key. */}
          {first.map((item, index) => (
            <ReceiptRow key={index} name={item.name} amount={item.amount} />
          ))}
          {more ? (
            <Text style={{ color: tokens.mutedForeground, ...typeScale.secondary }}>
              {t`${ph({ count: `${more.count}${more.atLeast ? "+" : ""}` })} more`}
            </Text>
          ) : null}
          {last.map((item, index) => (
            <ReceiptRow key={index} name={item.name} amount={item.amount} />
          ))}
          {total ? <ReceiptRow name={t`Total`} amount={total} /> : null}
        </View>
      ) : null}
      {amount ? (
        <ReceiptRow
          strong
          name={receipt.amountSource === "button" ? t`On the button` : t`Total`}
          amount={amount}
        />
      ) : null}
      <Text style={{ color: tokens.mutedForeground, ...typeScale.caption }}>
        {button
          ? t`Button “${button}” · read from the page, not checked`
          : t`Read from the page, not checked`}
      </Text>
    </View>
  );
}
