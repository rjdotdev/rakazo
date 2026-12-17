import { useLingui } from "@lingui/react/macro";
import type { CheckInFrequency, CheckInTone } from "@rakazo/contracts";
import {
  CHECK_IN_FREQUENCIES,
  CHECK_IN_TONES,
  CHECK_IN_TOPICS_MAX_LENGTH,
  checkInFrequencyOf,
  checkInToneOf,
} from "@rakazo/contracts";
import { useEffect, useRef, useState } from "react";
import type { MobileBot } from "../../lib/api/mobile-types";
import { useBotSetting } from "../../lib/bots/bot-setting";
import { SettingsGroup } from "../settings/settings-group";
import { GrowingTextInput } from "../ui/growing-text-input";
import { MenuPicker } from "../ui/menu-picker";

function useDraft(saved: string) {
  const [draft, setDraft] = useState(saved);
  const previous = useRef(saved);
  useEffect(() => {
    setDraft((current) => (current === previous.current ? saved : current));
    previous.current = saved;
  }, [saved]);
  return [draft, setDraft] as const;
}

export function CheckInSettings({
  botId,
  bot,
  canEdit,
  onFailed,
}: {
  botId: string;
  bot: Pick<MobileBot, "checkInFrequency" | "checkInTone" | "checkInRaise" | "checkInSkip">;
  canEdit: boolean;
  onFailed: (error: Error) => void;
}) {
  const { t } = useLingui();
  const frequency = useBotSetting(
    botId,
    "checkInFrequency",
    checkInFrequencyOf(bot.checkInFrequency),
    {
      onFailed,
    },
  );
  const tone = useBotSetting(botId, "checkInTone", checkInToneOf(bot.checkInTone), { onFailed });
  const raise = useBotSetting(botId, "checkInRaise", bot.checkInRaise ?? "", { onFailed });
  const skip = useBotSetting(botId, "checkInSkip", bot.checkInSkip ?? "", { onFailed });
  const [raiseDraft, setRaiseDraft] = useDraft(raise.value);
  const [skipDraft, setSkipDraft] = useDraft(skip.value);
  const frequencyLabels: Record<CheckInFrequency, string> = {
    daily: t`Daily`,
    every_3_days: t`Every 3 days`,
    weekly: t`Weekly`,
  };
  const toneLabels: Record<CheckInTone, string> = {
    default: t`Default`,
    brief: t`Brief`,
    warm: t`Warm`,
    formal: t`Formal`,
  };
  return (
    <>
      <SettingsGroup label={t`Check-ins`}>
        <MenuPicker
          choices={CHECK_IN_FREQUENCIES.map((key) => ({ key, label: frequencyLabels[key] }))}
          label={t`How often`}
          disabled={!canEdit}
          onChange={(key) => frequency.set(checkInFrequencyOf(key))}
          value={frequency.value}
        />
        <MenuPicker
          choices={CHECK_IN_TONES.map((key) => ({ key, label: toneLabels[key] }))}
          label={t`Tone`}
          disabled={!canEdit}
          onChange={(key) => tone.set(checkInToneOf(key))}
          value={tone.value}
        />
      </SettingsGroup>
      <SettingsGroup label={t`Raise in check-ins`}>
        <GrowingTextInput
          label={t`Raise in check-ins`}
          value={raiseDraft}
          maxLength={CHECK_IN_TOPICS_MAX_LENGTH}
          editable={canEdit}
          onChangeText={setRaiseDraft}
          onBlur={() => {
            if (raiseDraft.trim() !== raise.value) raise.set(raiseDraft);
          }}
          placeholder={t`Blocked work, decisions waiting on me`}
          fontSize={17}
        />
      </SettingsGroup>
      <SettingsGroup label={t`Skip in check-ins`}>
        <GrowingTextInput
          label={t`Skip in check-ins`}
          value={skipDraft}
          maxLength={CHECK_IN_TOPICS_MAX_LENGTH}
          editable={canEdit}
          onChangeText={setSkipDraft}
          onBlur={() => {
            if (skipDraft.trim() !== skip.value) skip.set(skipDraft);
          }}
          placeholder={t`Anything about the office move`}
          fontSize={17}
        />
      </SettingsGroup>
    </>
  );
}
