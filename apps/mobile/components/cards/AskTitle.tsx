import { MenuView } from "@expo/ui/community/menu";
import { useLingui } from "@lingui/react/macro";
import type { MessageBlock } from "@rakazo/contracts";
import { ALLOW_ANY_SITE_ANSWER } from "@rakazo/contracts";
import { approvalMenuAnswers, isApprovalAskBlock } from "@rakazo/core";
import { allowEverySiteLabel } from "@rakazo/i18n/approval-action";
import { paymentTitle } from "@rakazo/i18n/payment-card";
import { routineApprovalActionLabel } from "@rakazo/i18n/routine-approval";
import { typeScale } from "@rakazo/ui-tokens";
import type { TextProps } from "react-native";
import { Alert, Text, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import { plainAskTitle } from "../../lib/cards/ask-title";
import { openApprovalSettings } from "../../lib/cards/open-approval-settings";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

const APPROVAL_SETTINGS = "approval-settings";

/**
 * An ask card's title. A pending approval has a menu beside it with a routine's Always allow,
 * every site on a fetch, and the approval settings.
 */
export function AskTitle({
  block,
  bot,
  muted,
  textProps,
  onAnswer,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  /** Whose card it is. */
  bot: { id: string; name?: string };
  muted: boolean;
  textProps: TextProps;
  /** Given while the viewer can answer the card. */
  onAnswer?: (answer: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const menu =
    onAnswer &&
    block.status !== "answered" &&
    !block.instructionUpdate &&
    isApprovalAskBlock(block);
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 4 }}>
      <Text
        {...textProps}
        style={{
          flex: 1,
          color: muted ? tokens.mutedForeground : tokens.foreground,
          ...typeScale.cardTitle,
        }}
      >
        {block.emailEnvelope
          ? t`Send email?`
          : block.instructionUpdate
            ? t`Update instructions?`
            : block.order?.card
              ? paymentTitle(block.order)
              : plainAskTitle(block.text ?? "")}
      </Text>
      {menu ? <ApprovalMenu block={block} bot={bot} onAnswer={onAnswer} /> : null}
    </View>
  );
}

function ApprovalMenu({
  block,
  bot,
  onAnswer,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  bot: { id: string; name?: string };
  onAnswer: (answer: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const appearance = useResolvedAppearance();
  const tokens = useMobileTokens();
  const items = [
    ...approvalMenuAnswers(block).map((id) => ({
      id,
      title:
        id === ALLOW_ANY_SITE_ANSWER
          ? allowEverySiteLabel()
          : block.emailEnvelope
            ? t`Allow recipients for this bot`
            : (routineApprovalActionLabel(id) ?? ""),
    })),
    { id: APPROVAL_SETTINGS, title: t`Approval settings…` },
  ];
  return (
    <MenuView
      actions={items}
      colorScheme={appearance}
      onPressAction={({ nativeEvent }) =>
        nativeEvent.event === APPROVAL_SETTINGS
          ? void openApprovalSettings(block, bot)
          : onAnswer(nativeEvent.event).catch((error: unknown) =>
              Alert.alert(t`Could not submit answer`, errorText(error, t`Please try again.`)),
            )
      }
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={t`More approval options`}
        style={{
          alignItems: "center",
          justifyContent: "center",
          minWidth: 44,
          minHeight: 44,
          marginTop: -11,
          marginEnd: -12,
        }}
      >
        <NativeSymbol
          ios="ellipsis"
          android="ellipsis-horizontal"
          size={20}
          color={tokens.foreground}
        />
      </View>
    </MenuView>
  );
}
