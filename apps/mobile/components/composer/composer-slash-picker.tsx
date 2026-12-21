import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { AgentSkillCatalogEntry } from "@rakazo/contracts";
import type { SLASH_ACTIONS, SlashActionId } from "@rakazo/core";
import { truncateSlashDescription } from "@rakazo/core";
import type { RefObject } from "react";
import type { ScrollViewInstance } from "react-native";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";

export function ComposerSlashPicker({
  scrollRef,
  rowOffsets,
  skills,
  actions,
  activeIndex,
  actionLabel,
  onSkill,
  onAction,
}: {
  scrollRef: RefObject<ScrollViewInstance | null>;
  rowOffsets: RefObject<number[]>;
  skills: AgentSkillCatalogEntry[];
  actions: ReadonlyArray<(typeof SLASH_ACTIONS)[number]>;
  activeIndex: number | null;
  actionLabel: (id: SlashActionId) => string;
  onSkill: (skill: AgentSkillCatalogEntry) => void;
  onAction: (action: SlashActionId) => void;
}) {
  const tokens = useMobileTokens();
  const { t } = useLingui();
  return (
    <ScrollView
      ref={scrollRef}
      testID="slash-picker"
      keyboardShouldPersistTaps="handled"
      style={{
        flexGrow: 0,
        flexShrink: 1,
        marginTop: 12,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: tokens.border,
        backgroundColor: tokens.card,
        overflow: "hidden",
      }}
    >
      {skills.map((skill, index) => (
        <Pressable
          accessibilityRole="button"
          key={skill.id}
          accessibilityLabel={t`Skill ${ph({ name: skill.name })}`}
          onPress={() => onSkill(skill)}
          accessibilityState={{ selected: index === activeIndex }}
          onLayout={(event) => {
            rowOffsets.current[index] = event.nativeEvent.layout.y;
          }}
          style={{
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 10,
            paddingHorizontal: 14,
            paddingVertical: 10,
            backgroundColor: index === activeIndex ? tokens.muted : undefined,
          }}
        >
          <NativeSymbol
            ios="cube"
            android="cube-outline"
            size={16}
            color={tokens.mutedForeground}
          />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: tokens.foreground, fontSize: 14 }}>{skill.name}</Text>
            <Text
              numberOfLines={1}
              style={{ color: tokens.mutedForeground, fontSize: 12.5, marginTop: 2 }}
            >
              {truncateSlashDescription(skill.description)}
            </Text>
          </View>
        </Pressable>
      ))}
      {actions.map((action, index) => (
        <Pressable
          accessibilityRole="button"
          key={action.id}
          accessibilityLabel={actionLabel(action.id)}
          onPress={() => onAction(action.id)}
          accessibilityState={{ selected: skills.length + index === activeIndex }}
          onLayout={(event) => {
            rowOffsets.current[skills.length + index] = event.nativeEvent.layout.y;
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 14,
            paddingVertical: 10,
            backgroundColor: skills.length + index === activeIndex ? tokens.muted : undefined,
          }}
        >
          <NativeSymbol
            ios="gearshape"
            android="settings-outline"
            size={16}
            color={tokens.mutedForeground}
          />
          <Text style={{ color: tokens.foreground, fontSize: 14 }}>{actionLabel(action.id)}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}
