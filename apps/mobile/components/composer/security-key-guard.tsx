import { useLingui } from "@lingui/react/macro";
import { isYubicoOtp } from "@rakazo/core";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

/** Pauses send when the draft is only a hardware security key OTP code. */
export function useSecurityKeyGuard(draft: string, eligible: boolean) {
  const [warnedText, setWarnedText] = useState<string | null>(null);
  return {
    open: eligible && warnedText !== null && warnedText === draft,
    clear: () => setWarnedText(null),
    check(text: string, canGuard: boolean): boolean {
      if (!canGuard || !isYubicoOtp(text)) return false;
      setWarnedText(text);
      return true;
    },
  };
}

export function SecurityKeyWarning({
  open,
  sendDisabled,
  onClear,
  onSendAnyway,
}: {
  open: boolean;
  sendDisabled?: boolean;
  onClear: () => void;
  onSendAnyway: () => void;
}) {
  const tokens = useMobileTokens();
  const { t } = useLingui();
  if (!open) return null;
  return (
    <View
      testID="security-key-warning"
      accessibilityRole="alert"
      style={{
        marginTop: 12,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: tokens.warning,
        backgroundColor: tokens.card,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <NativeSymbol
          ios="exclamationmark.triangle"
          android="warning-outline"
          size={16}
          color={tokens.warning}
        />
        <Text style={{ flex: 1, color: tokens.foreground, fontSize: 13 }}>
          {t`Looks like a security key press.`}
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Clear`}
          hitSlop={4}
          onPress={onClear}
          style={{
            flex: 1,
            minHeight: 36,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: tokens.border,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 12,
          }}
        >
          <Text style={{ color: tokens.foreground, fontSize: 13, fontWeight: "500" }}>
            {t`Clear`}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Send anyway`}
          disabled={sendDisabled}
          hitSlop={4}
          onPress={onSendAnyway}
          style={{
            flex: 1,
            minHeight: 36,
            borderRadius: 10,
            backgroundColor: tokens.primary,
            alignItems: "center",
            justifyContent: "center",
            paddingHorizontal: 12,
            opacity: sendDisabled ? 0.5 : 1,
          }}
        >
          <Text style={{ color: tokens.primaryForeground, fontSize: 13, fontWeight: "600" }}>
            {t`Send anyway`}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
