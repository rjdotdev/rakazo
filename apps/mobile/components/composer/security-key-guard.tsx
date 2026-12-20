import { useLingui } from "@lingui/react/macro";
import { securityKeyGuardLabels } from "@rakazo/i18n/security-key-guard";
import { Pressable, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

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
  useLingui();
  if (!open) return null;
  const labels = securityKeyGuardLabels();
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
        <Text style={{ flex: 1, color: tokens.foreground, fontSize: 13 }}>{labels.warning}</Text>
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={labels.clear}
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
            {labels.clear}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={labels.sendAnyway}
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
            {labels.sendAnyway}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
