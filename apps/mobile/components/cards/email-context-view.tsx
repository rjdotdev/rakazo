import { useLingui } from "@lingui/react/macro";
import { useAnsweredEmail } from "@rakazo/chat-ui/outgoing-draft";
import type { EmailContext, MessageBlock } from "@rakazo/contracts";
import { replyRecipients, signatureText } from "@rakazo/i18n/outgoing-draft";
import { typeScale } from "@rakazo/ui-tokens";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { openExternalUrl } from "../../lib/platform/open-url";
import { queryClient, rpcQuery } from "../../lib/query/query";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";

/** What a card's mailbox said, for its owner; for anyone else, only what the card itself says. */
export function useEmailContext({
  emailContext,
}: Extract<MessageBlock, { kind: "ask" }>): EmailContext | undefined {
  const id = emailContext?.id;
  const { data } = useQuery(
    {
      ...rpcQuery("threads/emailContext", { id: id ?? "" }),
      enabled: Boolean(id),
      // It is written once, with the card.
      staleTime: Number.POSITIVE_INFINITY,
    },
    queryClient,
  );
  return data ?? emailContext;
}

/** What the mailbox adds to an email that keeps the full approval card. */
export function EmailContextDetails({ block }: { block: Extract<MessageBlock, { kind: "ask" }> }) {
  const context = useEmailContext(block);
  return (
    <>
      {context?.signature ? <EmailSignature signature={context.signature} /> : null}
      {context?.answered ? <AnsweredEmail answered={context.answered} /> : null}
    </>
  );
}

/** The email a reply answers, as the person's mailbox has it. */
export function AnsweredEmail({ answered }: { answered: NonNullable<EmailContext["answered"]> }) {
  const { i18n, t } = useLingui();
  const tokens = useMobileTokens();
  const { subject, from, link } = answered;
  const recipients = replyRecipients(answered);
  const { expanded, toggle, quoted, sent } = useAnsweredEmail(answered, i18n.locale);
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
      {from ? <Text style={caption}>{from}</Text> : null}
      {sent ? <Text style={caption}>{sent}</Text> : null}
      {recipients ? <Text style={caption}>{recipients}</Text> : null}
      {quoted ? <Text style={caption}>{quoted.text}</Text> : null}
      {quoted?.long ? (
        <NativeActionButton
          label={expanded ? t`See less` : t`See more`}
          prominence="quiet"
          size="compact"
          fill={false}
          onPress={toggle}
        />
      ) : null}
    </View>
  );
}

export function EmailSignature({
  signature,
  children,
}: {
  signature: EmailContext["signature"];
  children?: ReactNode;
}) {
  useLingui();
  const tokens = useMobileTokens();
  return (
    <View style={styles.signature}>
      <Text style={[typeScale.secondary, { color: tokens.mutedForeground }]}>
        {signatureText(signature)}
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
