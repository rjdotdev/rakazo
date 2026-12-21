import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ApprovalStackGroup, ApprovalStackMessage, ApprovalStackView } from "@rakazo/core";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

export function ApprovalStackHeader<T extends ApprovalStackMessage>({
  group,
  view,
  onSelect,
  onToggleExpanded,
}: {
  group: ApprovalStackGroup<T>;
  view: ApprovalStackView;
  onSelect: (messageId: string) => void;
  onToggleExpanded: () => void;
}) {
  const tokens = useMobileTokens();
  const { t } = useLingui();
  const count = group.messages.length;
  const { expanded, activeIndex } = view;
  const statusText = expanded
    ? plural(count, { one: "# approval", other: "# approvals" })
    : t`${activeIndex + 1} of ${count}`;
  const steps = [
    {
      label: t`Previous approval`,
      target: group.messages[activeIndex - 1],
      ios: "chevron.left" as const,
      android: "chevron-back" as const,
    },
    {
      label: t`Next approval`,
      target: group.messages[activeIndex + 1],
      ios: "chevron.right" as const,
      android: "chevron-forward" as const,
    },
  ];

  return (
    <View
      style={styles.root}
      accessibilityLabel={plural(count, {
        one: "# pending approval",
        other: "# pending approvals",
      })}
    >
      <NativeSymbol
        ios="square.stack"
        android="layers-outline"
        size={14}
        color={tokens.mutedForeground}
      />
      <Text
        accessibilityLiveRegion="polite"
        style={[styles.count, { color: tokens.mutedForeground }]}
      >
        {statusText}
      </Text>
      <View style={styles.controls}>
        {!expanded
          ? steps.map((step) => (
              <Pressable
                key={step.ios}
                accessibilityRole="button"
                accessibilityLabel={step.label}
                accessibilityState={{ disabled: !step.target }}
                disabled={!step.target}
                hitSlop={10}
                onPress={() => step.target && onSelect(step.target.id)}
                style={({ pressed }) => [
                  styles.stepButton,
                  !step.target && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <NativeSymbol
                  ios={step.ios}
                  android={step.android}
                  size={14}
                  color={tokens.mutedForeground}
                />
              </Pressable>
            ))
          : null}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          hitSlop={10}
          onPress={onToggleExpanded}
          style={({ pressed }) => [styles.toggleButton, pressed && styles.pressed]}
        >
          <Text style={[styles.toggleText, { color: tokens.mutedForeground }]}>
            {expanded ? t`Collapse` : t`Show all`}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

export function ApprovalStackPeek({ layers }: { layers: 1 | 2 }) {
  const tokens = useMobileTokens();
  const card = { borderColor: tokens.border, backgroundColor: tokens.card };
  return (
    <>
      {layers === 2 ? <View pointerEvents="none" style={[styles.peekBack, card]} /> : null}
      <View
        pointerEvents="none"
        style={[
          styles.peekFront,
          layers === 2 ? styles.peekFrontRaised : styles.peekFrontBase,
          card,
        ]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  root: { width: "100%", maxWidth: 576, flexDirection: "row", alignItems: "center", gap: 6 },
  count: {
    ...typeScale.caption,
    fontWeight: fontWeight.medium,
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
  },
  controls: { marginStart: "auto", flexDirection: "row", alignItems: "center", gap: 4 },
  stepButton: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  toggleButton: { paddingHorizontal: 6, minHeight: 28, justifyContent: "center" },
  toggleText: { ...typeScale.caption, fontWeight: fontWeight.medium },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.65 },
  peekFront: {
    position: "absolute",
    start: 8,
    end: 8,
    height: 18,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    opacity: 0.75,
  },
  peekFrontBase: { bottom: 0 },
  peekFrontRaised: { bottom: 6 },
  peekBack: {
    position: "absolute",
    start: 16,
    end: 16,
    bottom: 0,
    height: 18,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    opacity: 0.5,
  },
});
