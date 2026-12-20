import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ApprovalStackGroup, ApprovalStackMessage } from "@rakazo/core";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

export function ApprovalStack<T extends ApprovalStackMessage>({
  group,
  renderMessage,
}: {
  group: ApprovalStackGroup<T>;
  renderMessage: (message: T) => ReactNode;
}) {
  const tokens = useMobileTokens();
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { messages } = group;
  const count = messages.length;
  const selectedIndex = selectedId
    ? messages.findIndex((message) => message.id === selectedId)
    : -1;
  const activeIndex = selectedIndex === -1 ? 0 : selectedIndex;

  const statusText = expanded
    ? plural(count, { one: "# approval", other: "# approvals" })
    : t`${activeIndex + 1} of ${count}`;

  return (
    <View
      style={styles.root}
      accessibilityLabel={plural(count, {
        one: "# pending approval",
        other: "# pending approvals",
      })}
    >
      <View style={styles.header}>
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
          {!expanded ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t`Previous approval`}
                accessibilityState={{ disabled: activeIndex === 0 }}
                disabled={activeIndex === 0}
                hitSlop={10}
                onPress={() => {
                  const prev = messages[activeIndex - 1];
                  if (prev) setSelectedId(prev.id);
                }}
                style={({ pressed }) => [
                  styles.stepButton,
                  activeIndex === 0 && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <NativeSymbol
                  ios="chevron.left"
                  android="chevron-back"
                  size={14}
                  color={tokens.mutedForeground}
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t`Next approval`}
                accessibilityState={{ disabled: activeIndex >= count - 1 }}
                disabled={activeIndex >= count - 1}
                hitSlop={10}
                onPress={() => {
                  const next = messages[activeIndex + 1];
                  if (next) setSelectedId(next.id);
                }}
                style={({ pressed }) => [
                  styles.stepButton,
                  activeIndex >= count - 1 && styles.disabled,
                  pressed && styles.pressed,
                ]}
              >
                <NativeSymbol
                  ios="chevron.right"
                  android="chevron-forward"
                  size={14}
                  color={tokens.mutedForeground}
                />
              </Pressable>
            </>
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            hitSlop={10}
            onPress={() => setExpanded((current) => !current)}
            style={({ pressed }) => [styles.toggleButton, pressed && styles.pressed]}
          >
            <Text style={[styles.toggleText, { color: tokens.mutedForeground }]}>
              {expanded ? t`Collapse` : t`Show all`}
            </Text>
          </Pressable>
        </View>
      </View>

      <View
        style={expanded ? styles.expandedList : count >= 3 ? styles.stackThree : styles.stackTwo}
      >
        {!expanded && count >= 3 ? (
          <View
            pointerEvents="none"
            style={[
              styles.peekBack,
              {
                borderColor: tokens.border,
                backgroundColor: tokens.card,
              },
            ]}
          />
        ) : null}
        {!expanded ? (
          <View
            pointerEvents="none"
            style={[
              styles.peekFront,
              count >= 3 ? styles.peekFrontRaised : styles.peekFrontBase,
              {
                borderColor: tokens.border,
                backgroundColor: tokens.card,
              },
            ]}
          />
        ) : null}
        {messages.map((message, index) => {
          const isHidden = !expanded && index !== activeIndex;
          return (
            <View
              key={message.id}
              style={isHidden ? styles.hidden : undefined}
              accessibilityElementsHidden={isHidden}
              importantForAccessibility={isHidden ? "no-hide-descendants" : "auto"}
            >
              {renderMessage(message)}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { width: "100%", maxWidth: 576, gap: 6 },
  header: { flexDirection: "row", alignItems: "center", gap: 6 },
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
  hidden: { display: "none" },
  expandedList: { gap: 8 },
  stackTwo: { position: "relative", paddingBottom: 6 },
  stackThree: { position: "relative", paddingBottom: 12 },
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
