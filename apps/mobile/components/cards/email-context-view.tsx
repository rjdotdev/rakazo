import { useLingui } from "@lingui/react/macro";
import type { EmailContext } from "@rakazo/contracts";
import { answeredEmailText } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { openExternalUrl } from "../../lib/platform/open-url";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";

/** The email a reply answers, as the person's mailbox has it. */
export function AnsweredEmail({ answered }: { answered: NonNullable<EmailContext["answered"]> }) {
  const { i18n, t } = useLingui();
  const tokens = useMobileTokens();
  const [expanded, setExpanded] = useState(false);
  const { subject, from, replyTo, date, link } = answered;
  const quoted = answered.text ? answeredEmailText(answered.text, expanded) : undefined;
  const sent = date
    ? new Intl.DateTimeFormat(i18n.locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(date),
      )
    : undefined;
  const caption = [typeScale.caption, { color: tokens.mutedForeground }];
  const title = (
    <Text
      style={[
        styles.title,
        typeScale.secondary,
        { color: subject ? tokens.foreground : tokens.mutedForeground },
      ]}
    >
      {subject ? t`In reply to ${subject}` : t`In an existing conversation`}
    </Text>
  );
  return (
    <View style={[styles.answered, { borderStartColor: tokens.border }]}>
      {link ? (
        <Pressable
          accessibilityRole="link"
          onPress={() => void openExternalUrl(link)}
          hitSlop={8}
          style={({ pressed }) => [styles.link, pressed && styles.pressed]}
        >
          {title}
          <NativeSymbol
            ios="arrow.up.right"
            android="open-outline"
            size={12}
            color={tokens.mutedForeground}
          />
        </Pressable>
      ) : (
        title
      )}
      {from || sent ? (
        <Text style={caption}>{[from, sent].filter(Boolean).join(" · ")}</Text>
      ) : null}
      {replyTo ? <Text style={caption}>{t`Replies go to ${replyTo}`}</Text> : null}
      {quoted ? <Text style={caption}>{quoted.text}</Text> : null}
      {quoted?.long ? (
        <NativeActionButton
          label={expanded ? t`See less` : t`See more`}
          prominence="quiet"
          size="compact"
          fill={false}
          onPress={() => setExpanded(!expanded)}
        />
      ) : null}
    </View>
  );
}

/** The signature the mailbox adds, or that it adds one when its text could not be read. */
export function EmailSignature({
  signature,
  children,
}: {
  signature: EmailContext["signature"];
  children?: ReactNode;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  return (
    <View style={styles.signature}>
      <Text style={[typeScale.secondary, { color: tokens.mutedForeground }]}>
        {signature?.text ?? t`Your Gmail signature will be added`}
      </Text>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  answered: { borderStartWidth: 1, paddingStart: 10, gap: 4 },
  link: { flexDirection: "row", alignItems: "center", gap: 4 },
  pressed: { opacity: 0.6 },
  title: { flexShrink: 1, fontWeight: "500" },
  signature: { alignItems: "flex-start", gap: 2 },
});
