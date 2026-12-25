import { useLingui } from "@lingui/react/macro";
import * as Clipboard from "expo-clipboard";
import { useCallback, useContext } from "react";
import { Alert, Linking, Platform } from "react-native";
import { ComposerOfferContext } from "../composer/composer-offer";
import { useDateLocale } from "../i18n/i18n";
import { useResolvedAppearance } from "../native/native";
import { iosAtLeast } from "../native/native-controls";
import { useThreadReadOnly } from "../thread/thread-read-only";
import { contactLinkMenu } from "./contact-link-actions";
import { presentMessageActionSheet } from "./message-action-sheet";

/** Opens the menu for a phone number, email address or date in a bot's message. */
export function useContactLinkMenu(oneBot: boolean) {
  const { t } = useLingui();
  const locale = useDateLocale();
  const colorScheme = useResolvedAppearance();
  const offerText = useContext(ComposerOfferContext);
  const readOnly = useThreadReadOnly();
  const offer = oneBot && !readOnly ? offerText : null;
  return useCallback(
    (url: string, eventTitle?: string) => {
      const failed = () => Alert.alert(t`Could not complete action`, t`Try again.`);
      const menu = contactLinkMenu(
        url,
        {
          os: Platform.OS,
          locale,
          openURL: (target) => Linking.openURL(target),
          copy: (text) => Clipboard.setStringAsync(text),
          createEvent: async (event) => {
            const calendar = await import("expo-calendar/legacy");
            // Before iOS 17 the event editor opens only with calendar access.
            if (
              Platform.OS === "ios" &&
              !iosAtLeast(17) &&
              !(await calendar.requestCalendarPermissionsAsync()).granted
            )
              return Alert.alert(
                t`Calendar access is off`,
                t`Allow calendar access for this app in Settings, then try again.`,
              );
            await calendar.createEventInCalendarAsync(event);
          },
          offer,
          failed,
        },
        eventTitle,
      );
      if (!menu) return failed();
      presentMessageActionSheet({ ...menu, cancel: t`Cancel`, more: t`More`, colorScheme });
    },
    [t, locale, colorScheme, offer],
  );
}
