import { useLingui } from "@lingui/react/macro";
import type { MessageBlock } from "@rakazo/contracts";
import { typeScale } from "@rakazo/ui-tokens";
import { Pressable, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import type { MessageActionProps } from "../thread/message-bubble";
import { ThreadCard } from "./ThreadCard";

/** What teammates answered. Their words are shown quoted, as text only. */
export function TeammateRepliesCard({
  block,
  actionProps,
}: {
  block: Extract<MessageBlock, { kind: "teammate_replies" }>;
  actionProps: MessageActionProps;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const unanswered = {
    no_answer: t`No answer`,
    not_sent: t`Not sent`,
    unconfirmed: t`Could not confirm it was sent`,
  };
  return (
    <Pressable {...actionProps}>
      <ThreadCard surface="card" gap={10}>
        <Text style={{ ...typeScale.cardTitle, color: tokens.foreground }}>
          {t`Teammate replies`}
        </Text>
        {block.summary ? (
          <Text style={{ ...typeScale.body, color: tokens.foreground }}>{block.summary}</Text>
        ) : null}
        {block.replies.map((reply) => (
          <View key={reply.name} style={{ gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: tokens.mutedForeground }}>
              {reply.name}
            </Text>
            <Text
              style={{
                ...typeScale.body,
                color: reply.state === "answered" ? tokens.foreground : tokens.mutedForeground,
              }}
            >
              {reply.state === "answered" ? `“${reply.text}”` : unanswered[reply.state]}
            </Text>
          </View>
        ))}
      </ThreadCard>
    </Pressable>
  );
}
