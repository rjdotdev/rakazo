import { useLingui } from "@lingui/react/macro";
import type { MeetingSafetyConfig } from "@rakazo/contracts";
import { canLeaveMeeting } from "@rakazo/contracts";
import { DEFAULT_MEETING_SAFETY, showCalendarStatusRetry } from "@rakazo/core";
import type { MeetingSafetyAction } from "@rakazo/i18n/meeting";
import {
  meetingPlatformLabel,
  meetingSafetyActionLabel,
  meetingSafetyActions,
  meetingSafetyLabel,
  meetingStatusLabel,
  meetingTime,
} from "@rakazo/i18n/meeting";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Alert, Platform, ScrollView, StyleSheet, Text } from "react-native";
import { NativeActionButton } from "../components/native/native-action-button";
import {
  SettingsGroup,
  SettingsInputRow,
  SettingsRow,
  SettingsSwitch,
} from "../components/settings/settings-group";
import { LoadFailure } from "../components/ui/load-failure";
import { useSpaceChanges } from "../lib/api/roster-signals";
import { errorText } from "../lib/api/user-error";
import { mobileTokens } from "../lib/appearance/appearance";
import { useDateLocale } from "../lib/i18n/i18n";
import { useSideInsets } from "../lib/layout/side-insets";
import { showIOSActionSheet } from "../lib/native/ios-action-sheet";
import { native, useThemedStyles } from "../lib/native/native";
import { useScreenHeader } from "../lib/navigation/screen-header";
import { rpcQuery, useSave } from "../lib/query/query";
import { useScreenQuery } from "../lib/query/screen-query";

export default function MeetingsScreen() {
  const { t } = useLingui();
  const dateLocale = useDateLocale();
  const router = useRouter();
  const { botId = "" } = useLocalSearchParams<{ botId?: string }>();
  const [url, setUrl] = useState("");
  const [domainInput, setDomainInput] = useState("");
  const sideInsets = useSideInsets();
  const styles = useThemedStyles(createStyles);
  const read = rpcQuery("meetings/list", { botId });
  const list = useScreenQuery(read, { enabled: Boolean(botId) });
  const calendar = useScreenQuery(rpcQuery("meetingCalendar/status", { botId }), {
    enabled: Boolean(botId && list.data?.enabled),
  });
  const calendarStatusRetry = list.data?.enabled && showCalendarStatusRetry(calendar);
  const focused = useIsFocused();
  useSpaceChanges(
    "meetings",
    () => list.refetch({ cancelRefetch: false }),
    focused && Boolean(botId),
  );

  const join = useSave({
    save: (url: string, send) => send("meetings/join", { botId, url, shareTranscript: true }),
    stale: [read.queryKey],
    onSaved: () => setUrl(""),
  });
  const leave = useSave({
    save: (id: string, send) => send("meetings/leave", { id }),
    stale: [read.queryKey],
  });
  const saveSafety = useSave<{ safety: MeetingSafetyConfig; clearDomain?: boolean }>({
    save: ({ safety: next }, send) => send("meetings/updateSafety", { botId, safety: next }),
    stale: [read.queryKey, rpcQuery("meetingCalendar/upcoming", { botId }).queryKey],
    onSaved: (_saved, input) => {
      if (input.clearDomain) setDomainInput("");
    },
  });
  const safety = list.data?.safety ?? DEFAULT_MEETING_SAFETY;
  const organizationTrustedDomains = list.data?.organizationTrustedDomains ?? [];
  const updateSafety = (patch: Partial<MeetingSafetyConfig>) =>
    saveSafety.run({ safety: { ...safety, ...patch } });
  const addDomain = () => {
    const trimmed = domainInput.trim();
    if (!trimmed || saveSafety.pending) return;
    saveSafety.run({
      safety: { ...safety, trustedDomains: [...safety.trustedDomains, trimmed] },
      clearDomain: true,
    });
  };
  const control = useSave<
    { action: MeetingSafetyAction; id: string },
    { requiresRejoin?: boolean } | unknown
  >({
    save: ({ action, id }, send) => {
      switch (action) {
        case "disableInteractivity":
          return send("meetings/setInteractivity", { id, enabled: false });
        case "enableInteractivity":
          return send("meetings/setInteractivity", { id, enabled: true });
        case "turnOffCamera":
          return send("meetings/turnOffCamera", { id });
        case "confirmTrust":
          return send("meetings/confirmTrust", { id });
      }
    },
    stale: [read.queryKey],
    onSaved: (saved, { action }) => {
      if (
        action === "confirmTrust" &&
        typeof saved === "object" &&
        saved !== null &&
        "requiresRejoin" in saved &&
        saved.requiresRejoin
      ) {
        Alert.alert(
          t`Trust confirmed`,
          t`Interactivity cannot be re-enabled during a live call. Leave the meeting and add the bot again to turn it back on.`,
        );
      }
    },
  });
  const busy = join.pending || leave.pending || saveSafety.pending || control.pending;
  const error = join.error ?? leave.error ?? saveSafety.error ?? control.error ?? list.error;
  const errorMessage = error ? errorText(error, t`Could not update meetings`) : "";
  useScreenHeader({ title: t`Meetings` });

  return (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={styles.content}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      {list.data?.enabled ? (
        <>
          <SettingsGroup
            label={t`Meeting link`}
            footer={t`Get permission to record and share the transcript with this Space.`}
          >
            <SettingsInputRow
              accessibilityLabel={t`Meeting link`}
              keyboardType="url"
              autoCorrect={false}
              autoCapitalize="none"
              editable={!busy}
              value={url}
              onChangeText={(value) => {
                join.reset();
                setUrl(value);
              }}
            />
          </SettingsGroup>
          <NativeActionButton
            label={t`Join meeting`}
            busy={join.pending}
            disabled={busy || !url.trim()}
            onPress={() => join.run(url.trim())}
          />
          <SettingsGroup label={t`Safety`}>
            <SettingsSwitch
              key="listen-only"
              label={t`Listen-only`}
              detail={t`Join silently to transcribe only.`}
              value={safety.listenOnly}
              disabled={busy}
              onChange={(listenOnly) => updateSafety({ listenOnly })}
            />
            <SettingsSwitch
              key="no-interaction"
              label={t`No interaction`}
              detail={t`Block speaking, chat, and reactions.`}
              value={safety.listenOnly || safety.noInteraction}
              disabled={busy || safety.listenOnly}
              onChange={(noInteraction) => updateSafety({ noInteraction })}
            />
            <SettingsSwitch
              key="camera-off"
              label={t`Camera off`}
              detail={t`Keep the bot camera disabled.`}
              value={safety.cameraOff}
              disabled={busy}
              onChange={(cameraOff) => updateSafety({ cameraOff })}
            />
            <SettingsSwitch
              key="trusted-only"
              label={t`Trusted meetings only`}
              detail={t`Verify organizer and domain before joining.`}
              value={safety.trustedMeetingCheck}
              disabled={busy}
              onChange={(trustedMeetingCheck) => updateSafety({ trustedMeetingCheck })}
            />
            {safety.trustedMeetingCheck ? (
              <SettingsRow
                key="untrusted-policy"
                title={t`Untrusted meetings`}
                value={safety.untrustedPolicy === "block" ? t`Block` : t`Downgrade`}
                disabled={busy}
                onPress={() =>
                  updateSafety({
                    untrustedPolicy: safety.untrustedPolicy === "block" ? "downgrade" : "block",
                  })
                }
              />
            ) : null}
          </SettingsGroup>
          {safety.trustedMeetingCheck ? (
            <SettingsGroup
              label={t`Trusted domains`}
              footer={
                safety.trustedDomains.length === 0 && organizationTrustedDomains.length > 0
                  ? t`Using organization domains: ${organizationTrustedDomains.join(", ")}`
                  : undefined
              }
            >
              <SettingsInputRow
                key="trusted-domain-input"
                accessibilityLabel={t`Trusted domain`}
                placeholder="example.com"
                autoCorrect={false}
                autoCapitalize="none"
                returnKeyType="done"
                editable={!busy}
                value={domainInput}
                onChangeText={(value) => {
                  saveSafety.reset();
                  setDomainInput(value);
                }}
                onSubmitEditing={addDomain}
              />
              {safety.trustedDomains.map((domain) => (
                <SettingsRow
                  key={domain}
                  title={domain}
                  value={t`Remove`}
                  disabled={busy}
                  onPress={() =>
                    updateSafety({
                      trustedDomains: safety.trustedDomains.filter((item) => item !== domain),
                    })
                  }
                />
              ))}
            </SettingsGroup>
          ) : null}
        </>
      ) : list.isFetching ? (
        <ActivityIndicator accessibilityLabel={t`Loading meetings…`} />
      ) : list.data || !botId ? (
        <Text style={styles.note}>{t`Meeting joins are unavailable.`}</Text>
      ) : null}
      {list.error && !list.data ? (
        <LoadFailure
          message={errorMessage}
          onRetry={() => void list.refetch({ cancelRefetch: false })}
        />
      ) : errorMessage ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {errorMessage}
        </Text>
      ) : null}
      {!list.error && list.data?.meetings.length ? (
        <SettingsGroup accessibilityLabel={t`Recent meetings`}>
          {list.data.meetings.map((meeting) => {
            const canRead = meeting.transcriptAvailable;
            const canLeave = canLeaveMeeting(meeting.status);
            const time =
              canRead || !canLeave ? meetingTime(meeting.createdAt, dateLocale) : undefined;
            const safetySummary = meetingSafetyLabel(meeting.safety);
            const baseDetail = canRead
              ? time
              : (meeting.error ?? meetingStatusLabel(meeting.status));
            const detail =
              baseDetail && safetySummary
                ? `${baseDetail} (${safetySummary})`
                : (baseDetail ?? safetySummary);
            const safetyActions = canLeave
              ? meetingSafetyActions(meeting.status, meeting.safety)
              : [];
            const openRowActions = () => {
              if (!safetyActions.length) return;
              const title = meetingPlatformLabel(meeting.platform);
              const options = safetyActions.map(meetingSafetyActionLabel);
              if (Platform.OS === "ios") {
                showIOSActionSheet(
                  { title, options: [...options, t`Cancel`], cancelButtonIndex: options.length },
                  (index) => {
                    const picked = safetyActions[index];
                    if (picked) control.run({ action: picked, id: meeting.id });
                  },
                );
                return;
              }
              Alert.alert(title, undefined, [
                ...safetyActions.map((action, index) => ({
                  text: options[index]!,
                  onPress: () => control.run({ action, id: meeting.id }),
                })),
                { text: t`Cancel`, style: "cancel" },
              ]);
            };
            const pressable = canRead || safetyActions.length > 0;
            return (
              <SettingsRow
                key={meeting.id}
                title={meetingPlatformLabel(meeting.platform)}
                detail={detail}
                value={canRead ? undefined : time}
                chevron={canRead ? "right" : undefined}
                accessibilityRole={pressable ? "button" : undefined}
                accessibilityHint={
                  canRead ? t`View transcript` : pressable ? t`Meeting actions` : undefined
                }
                onPress={
                  canRead
                    ? () =>
                        router.push({
                          pathname: "/meeting-transcript",
                          params: { id: meeting.id, botId },
                        })
                    : safetyActions.length > 0
                      ? openRowActions
                      : undefined
                }
                trailing={
                  canLeave ? (
                    <NativeActionButton
                      label={t`Leave meeting`}
                      prominence="secondary"
                      size="compact"
                      disabled={busy}
                      onPress={() => leave.run(meeting.id)}
                    />
                  ) : undefined
                }
              />
            );
          })}
        </SettingsGroup>
      ) : null}
      {list.data?.enabled && calendar.data?.available ? (
        <SettingsGroup>
          <SettingsRow
            title={t`Auto-join`}
            chevron="right"
            onPress={() => router.push({ pathname: "/meeting-calendar", params: { botId } })}
          />
        </SettingsGroup>
      ) : calendarStatusRetry ? (
        <SettingsGroup label={t`Auto-join`}>
          <SettingsRow
            title={t`Could not load calendar`}
            value={t`Try again`}
            disabled={calendar.isFetching}
            onPress={() => void calendar.refetch()}
          />
        </SettingsGroup>
      ) : null}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { padding: 16, gap: 16 },
    note: { color: native.secondaryLabel },
    error: { color: mobileTokens().destructive },
  });
}
