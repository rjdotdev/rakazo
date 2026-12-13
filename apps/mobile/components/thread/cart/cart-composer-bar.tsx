import { ph, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../../lib/native/native";
import { GlassSurface } from "../../native/glass-surface";
import { NativeSymbol } from "../../native/native-symbol";
import type { ThreadCartModel } from "./use-thread-cart";

/**
 * Native Cart button sitting right above the message composer once the cart holds items.
 */
export function CartComposerBar({ cart }: { cart: ThreadCartModel }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  if (cart.totalQuantity <= 0) return null;
  const countLabel = plural(cart.totalQuantity, { one: "# item", other: "# items" });
  const accessibilityLabel = cart.hasNeedsInput
    ? t`Cart (${ph({ count: countLabel })}, needs your input)`
    : t`Cart (${ph({ count: countLabel })})`;

  return (
    <View style={styles.wrapper} pointerEvents="box-none">
      <GlassSurface
        style={styles.pill}
        fallbackStyle={{
          backgroundColor: tokens.card,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: tokens.border,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          onPress={() => cart.setOpen(true)}
          style={({ pressed }) => [styles.press, pressed && styles.pressed]}
        >
          <View style={styles.leading}>
            <NativeSymbol ios="cart" android="cart-outline" size={17} color={tokens.foreground} />
            <Text style={[styles.label, { color: tokens.foreground }]}>{t`Cart`}</Text>
            <View style={[styles.countBadge, { backgroundColor: tokens.secondary }]}>
              <Text style={[styles.countText, { color: tokens.foreground }]}>
                {cart.totalQuantity}
              </Text>
            </View>
          </View>
          <View style={styles.trailing}>
            {cart.hasNeedsInput ? (
              <View style={styles.statusRow}>
                <View style={[styles.statusDot, { backgroundColor: tokens.warning }]} />
                <Text style={[styles.statusText, { color: tokens.warning }]}>
                  {t`Needs your input`}
                </Text>
              </View>
            ) : cart.hasActiveCheckout ? (
              <Text style={[styles.statusText, { color: tokens.mutedForeground }]}>
                {t`Checking out…`}
              </Text>
            ) : null}
            <NativeSymbol
              ios="chevron.right"
              android="chevron-forward"
              size={14}
              color={tokens.mutedForeground}
            />
          </View>
        </Pressable>
      </GlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { paddingHorizontal: 16, marginBottom: 8 },
  pill: { borderRadius: 16, overflow: "hidden" },
  press: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  pressed: { opacity: 0.7 },
  leading: { flexDirection: "row", alignItems: "center", gap: 8 },
  label: { ...typeScale.body, fontWeight: fontWeight.medium },
  countBadge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  countText: { ...typeScale.caption, fontWeight: fontWeight.semibold },
  trailing: { flexDirection: "row", alignItems: "center", gap: 6 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { ...typeScale.footnote, fontWeight: fontWeight.medium },
});
