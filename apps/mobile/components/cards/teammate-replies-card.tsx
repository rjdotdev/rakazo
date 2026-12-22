import { useLingui } from "@lingui/react/macro";
import type { MessageBlock } from "@rakazo/contracts";
import { teammateRepliesTitle, teammateUnansweredLabel } from "@rakazo/i18n/teammate-replies";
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
  // Re-renders the shared labels when the language changes.
  useLingui();
  const tokens = useMobileTokens();
  return (
    <Pressable {...actionProps}>
      <ThreadCard surface="card" gap={10}>
        <Text style={{ ...typeScale.cardTitle, color: tokens.foreground }}>
          {teammateRepliesTitle()}
        </Text>
        {block.summary ? (
          <Text style={{ ...typeScale.body, color: tokens.foreground }}>{block.summary}</Text>
        ) : null}
        {block.replies.map((reply, index) => (
          <View key={`${index}:${reply.name}`} style={{ gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: tokens.mutedForeground }}>
              {reply.name}
            </Text>
            <Text
              style={{
                ...typeScale.body,
                color: reply.state === "answered" ? tokens.foreground : tokens.mutedForeground,
              }}
            >
              {reply.state === "answered"
                ? `“${reply.text}”`
                : teammateUnansweredLabel(reply.state)}
            </Text>
          </View>
        ))}
      </ThreadCard>
    </Pressable>
  );
}
