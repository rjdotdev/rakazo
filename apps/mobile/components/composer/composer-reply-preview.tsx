import { t } from "@lingui/core/macro";
import type { ReplyPreview } from "@rakazo/contracts";
import { REPLY_QUOTE_COMMENT_MAX_LENGTH } from "@rakazo/contracts";
import { replyLabel } from "@rakazo/core";
import { useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { mobileTokens } from "../../lib/appearance/appearance";
import type { MobileArtifactTarget } from "../../lib/artifacts/artifact-open";
import { NativeSymbol } from "../native/native-symbol";
import { ReplyThumbnail } from "./reply-thumbnail";

export function ComposerReplyPreview({
  author,
  quote,
  comment,
  onEditComment,
  text,
  attachment,
  threadTarget,
}: {
  author: string;
  quote?: string | null;
  /** The comment on the quote, shown dimmer under its excerpt. */
  comment?: string | null;
  /** Tapping a quote edits its comment; the new text is handed over when the field closes. */
  onEditComment?: (comment: string) => void;
  text: string;
  attachment?: ReplyPreview["attachment"];
  threadTarget?: MobileArtifactTarget;
}) {
  const tokens = mobileTokens();
  const editable = Boolean(quote && onEditComment);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  // Done blurs the field as well as submitting it; the comment is handed over once.
  const open = useRef(false);
  function startEditing() {
    open.current = true;
    setDraft(comment ?? "");
    setEditing(true);
  }
  function finishEditing() {
    if (!open.current) return;
    open.current = false;
    setEditing(false);
    onEditComment?.(draft);
  }
  const lines = (
    <>
      <Text style={{ color: tokens.mutedForeground, fontSize: 12 }} numberOfLines={1}>
        {author}
      </Text>
      <Text style={{ color: tokens.foreground, fontSize: 13 }} numberOfLines={1}>
        {replyLabel(quote, text, attachment, { photo: t`Photo`, attachment: t`Attachment` })}
      </Text>
      {editing ? (
        <TextInput
          autoFocus
          value={draft}
          onChangeText={setDraft}
          maxLength={REPLY_QUOTE_COMMENT_MAX_LENGTH}
          placeholder={t`Add an optional comment…`}
          placeholderTextColor={tokens.mutedForeground}
          accessibilityLabel={t`Add an optional comment…`}
          returnKeyType="done"
          onSubmitEditing={finishEditing}
          onBlur={finishEditing}
          style={{ color: tokens.mutedForeground, fontSize: 12, padding: 0 }}
        />
      ) : comment ? (
        <Text style={{ color: tokens.mutedForeground, fontSize: 12 }} numberOfLines={1}>
          {comment}
        </Text>
      ) : null}
    </>
  );
  return (
    <>
      {quote ? (
        <NativeSymbol
          ios="text.quote"
          android={{ material: "format-quote-open" }}
          size={13}
          color={tokens.mutedForeground}
        />
      ) : null}
      <ReplyThumbnail attachment={attachment} threadTarget={threadTarget} />
      {editable && !editing ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Edit comment on quote`}
          onPress={startEditing}
          style={{ flex: 1 }}
        >
          {lines}
        </Pressable>
      ) : (
        <View style={{ flex: 1 }}>{lines}</View>
      )}
    </>
  );
}
