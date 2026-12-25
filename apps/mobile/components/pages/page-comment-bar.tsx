import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { PageCitation } from "@rakazo/core";
import { citationKey } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import { Pressable, ScrollView, Text, View } from "react-native";
import { blockText } from "../../lib/api/mobile-types";
import { useMobileTokens } from "../../lib/native/native";
import type { usePageCommenting } from "../../lib/pages/use-page-commenting";
import { ReplyDismissButton } from "../composer/reply-dismiss-button";
import { NativeActionButton } from "../native/native-action-button";

/** What waits to be sent from the open page, or what became of it. */
export function PageCommentBar({
  citations,
  commenting,
  bottomInset,
  onEdit,
  onRemove,
  onOpenConversation,
}: {
  citations: readonly PageCitation[];
  commenting: ReturnType<typeof usePageCommenting>;
  bottomInset: number;
  onEdit: (citation: PageCitation) => void;
  onRemove: (citation: PageCitation) => void;
  onOpenConversation: () => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { comments, lost, moving, on, progress, sending } = commenting;
  const status = lost
    ? t`A commented part changed. Tap its comment to pick it again.`
    : on && !citations.length
      ? t`Tap anything to comment`
      : progress?.reply
        ? blockText(progress.reply)
        : progress?.working === "waiting"
          ? t`Waiting for your answer in the chat`
          : progress
            ? t`Editing the page...`
            : null;
  const line = moving ? t`Tap the part this comment is about` : status;
  if (!citations.length && !line) return null;
  const count = comments.length;
  return (
    <View style={{ gap: 8, paddingHorizontal: 12, paddingTop: 8, paddingBottom: bottomInset + 8 }}>
      {line ? (
        <Text
          accessibilityLiveRegion="polite"
          numberOfLines={3}
          style={{ ...typeScale.footnote, color: tokens.mutedForeground }}
        >
          {line}
        </Text>
      ) : null}
      {citations.length ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <ScrollView horizontal style={{ flex: 1 }} contentContainerStyle={{ gap: 8 }}>
            {citations.map((q) => (
              <View
                key={citationKey(q)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  backgroundColor: tokens.card,
                  borderRadius: 12,
                  paddingStart: 10,
                }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    q.pick ? t`Edit comment: ${q.comment ?? ""}` : t`Edit citation: ${q.text}`
                  }
                  onPress={() => (q.lost ? commenting.pickAgain(q) : onEdit(q))}
                >
                  <Text
                    numberOfLines={1}
                    style={{
                      maxWidth: 160,
                      color: q.lost ? tokens.mutedForeground : tokens.foreground,
                    }}
                  >
                    {q.comment?.trim() || q.text}
                  </Text>
                </Pressable>
                <ReplyDismissButton onPress={() => onRemove(q)} />
              </View>
            ))}
          </ScrollView>
          {count ? (
            <NativeActionButton
              label={t`${plural(count, { one: "Send # comment", other: "Send # comments" })}`}
              size="compact"
              fill={false}
              busy={sending}
              disabled={lost}
              onPress={() => void commenting.send()}
            />
          ) : (
            <NativeActionButton
              label={t`Open conversation`}
              size="compact"
              onPress={onOpenConversation}
            />
          )}
        </View>
      ) : null}
    </View>
  );
}
