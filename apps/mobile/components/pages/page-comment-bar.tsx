import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { PageCitation } from "@rakazo/core";
import { citationKey, isPageComment } from "@rakazo/core";
import { typeScale } from "@rakazo/ui-tokens";
import { Pressable, ScrollView, Text, View } from "react-native";
import { blockText } from "../../lib/api/mobile-types";
import { useMobileTokens } from "../../lib/native/native";
import type { usePageCommenting } from "../../lib/pages/use-page-commenting";
import { ReplyDismissButton } from "../composer/reply-dismiss-button";
import { NativeActionButton } from "../native/native-action-button";

/** What waits to be sent from the open page, or what became of it. */
export function PageCommentBar({
  commenting,
  bottomInset,
  onEditPassage,
  onOpenConversation,
}: {
  commenting: ReturnType<typeof usePageCommenting>;
  bottomInset: number;
  onEditPassage: (citation: PageCitation) => void;
  onOpenConversation: () => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const { store, citations, count, lost, moving, on, progress, sending } = commenting;
  const silent = progress?.state === "silent";
  const status = lost
    ? t`A commented part changed. Tap its comment to pick it again.`
    : on && !citations.length
      ? t`Tap anything to comment`
      : !progress
        ? null
        : progress.state === "replied"
          ? blockText(progress.reply)
          : progress.state === "silent"
            ? t`The bot stopped without an answer. The conversation shows why.`
            : progress.run.status.startsWith("waiting")
              ? t`Waiting for your answer in the chat`
              : progress.state === "queued"
                ? t`Your comments are next, after what the bot is doing now`
                : t`Editing the page...`;
  const line = moving ? t`Tap the part this comment is about` : status;
  if (!citations.length && !line) return null;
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
                  onPress={() => {
                    if (!isPageComment(q)) onEditPassage(q);
                    else if (q.lost) store.pickAgain(q);
                    else store.edit(q);
                  }}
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
                <ReplyDismissButton onPress={() => store.remove(q)} />
              </View>
            ))}
          </ScrollView>
          {count ? (
            <NativeActionButton
              label={t`${plural(count, { one: "Send # comment", other: "Send # comments" })}`}
              size="compact"
              fill={false}
              busy={sending}
              disabled={!commenting.canSend}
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
      ) : silent ? (
        <NativeActionButton
          label={t`Open conversation`}
          size="compact"
          onPress={onOpenConversation}
        />
      ) : null}
    </View>
  );
}
