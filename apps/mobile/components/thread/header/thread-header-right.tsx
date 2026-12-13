import { t } from "@lingui/core/macro";
import type { ImperativeRouter, NativeStackNavigationOptions } from "expo-router";
import { Pressable, Text, View } from "react-native";
import { iosAtLeast } from "../../../lib/native/native-controls";
import { NativeSymbol } from "../../native/native-symbol";
import { trailingHeaderOptions } from "../../native/sheet-header";

export function openInvite(router: ImperativeRouter) {
  router.push("/invite");
}

/** Chat actions keep their shape from the route's first frame through the live header. */
export function threadHeaderRight({
  inGroup,
  readOnly,
  color,
  onGroupSettings,
  onInvite,
  onShowPins,
  cart,
  restore,
}: {
  inGroup: boolean;
  readOnly: boolean;
  color: string;
  onGroupSettings: () => void;
  onInvite?: () => void;
  onShowPins?: () => void;
  cart?: { count: number; onPress: () => void };
  restore?: { onPress: () => void; pending?: boolean };
}): NativeStackNavigationOptions {
  const onChatAction = readOnly ? undefined : inGroup ? onGroupSettings : onInvite;
  const chatAction = onChatAction
    ? ({
        title: inGroup ? t`Group settings` : t`Invite a friend`,
        ios: inGroup ? "gearshape" : "gift",
        android: inGroup ? "settings-outline" : "gift-outline",
        onPress: onChatAction,
      } as const)
    : null;
  const pinsAction = onShowPins
    ? ({
        title: t`Pinned messages`,
        ios: "pin",
        android: "pin-outline",
        onPress: onShowPins,
      } as const)
    : null;
  const cartAction = cart
    ? ({
        title: t`Cart (${cart.count})`,
        ios: "cart",
        android: "cart-outline",
        onPress: cart.onPress,
        badge: String(cart.count),
      } as const)
    : null;
  const actions = [chatAction, pinsAction, cartAction].filter((action) => action !== null);
  const restoreOptions = restore
    ? trailingHeaderOptions(t`Restore`, restore.onPress, restore.pending)
    : undefined;
  if (!actions.length) {
    return restoreOptions ?? { headerRight: undefined, unstable_headerRightItems: undefined };
  }
  return {
    unstable_headerRightItems: iosAtLeast(26)
      ? () => [
          ...(restoreOptions?.unstable_headerRightItems?.() ?? []),
          ...actions.map(
            (action) =>
              ({
                type: "button",
                label: action.title,
                accessibilityLabel: action.title,
                icon: { type: "sfSymbol", name: action.ios },
                onPress: action.onPress,
                ...("badge" in action ? { badge: { value: action.badge } } : {}),
              }) as const,
          ),
        ]
      : undefined,
    headerRight: () => (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        {actions.toReversed().map((action) => (
          <Pressable
            key={action.ios}
            accessibilityRole="button"
            accessibilityLabel={action.title}
            hitSlop={8}
            onPress={action.onPress}
            style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
          >
            <NativeSymbol ios={action.ios} android={action.android} size={21} color={color} />
            {"badge" in action ? (
              <Text style={{ color, fontVariant: ["tabular-nums"] }}>{action.badge}</Text>
            ) : null}
          </Pressable>
        ))}
        {restoreOptions?.headerRight?.()}
      </View>
    ),
  };
}
