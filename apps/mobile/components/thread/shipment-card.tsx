import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  RemoteImagesContext,
  remoteImageRenders,
  useNativeLinkConfirm,
} from "@rakazo/chat-ui/native";
import type { ProductItem, Shipment } from "@rakazo/contracts";
import { pageCardSuperseded, shipmentCard } from "@rakazo/core";
import { formatRelativeTime } from "@rakazo/i18n/activity";
import { shipmentLabels } from "@rakazo/i18n/shipment";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import type { ComponentProps } from "react";
import { useContext } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { dateLocaleForUi } from "../../lib/i18n/i18n";
import { useMobileTokens } from "../../lib/native/native";
import { NewestPageCards } from "../../lib/pages/page-card";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";
import type { MessageActionProps } from "./message-bubble";
import { StoreMark } from "./products-block";

type StageIcon = Pick<ComponentProps<typeof NativeSymbol>, "ios" | "android">;
const STAGE_ICONS: Partial<Record<NonNullable<Shipment["stage"]>, StageIcon>> = {
  ordered: { ios: "shippingbox", android: "cube-outline" },
  in_transit: { ios: "truck.box", android: { material: "truck-outline" } },
  out_for_delivery: { ios: "house", android: "home-outline" },
  delivered: { ios: "checkmark", android: "checkmark" },
};

/** One order's status, folded to its store and number once a later card shows it. */
export function ShipmentCard({
  items,
  shipment,
  checkedAt,
  messageId,
  actionProps,
}: {
  items: readonly ProductItem[];
  shipment: Shipment;
  checkedAt: string | undefined;
  messageId: string;
  actionProps: MessageActionProps;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const open = useNativeLinkConfirm();
  const updated = pageCardSuperseded(useContext(NewestPageCards), messageId, { items, shipment });
  const card = shipmentCard(items, shipment);
  const { store, orderHref, trackingHref, progress } = card;
  // The bot writes the photo URL, which can carry chat text to its host, so photos follow the
  // reader's choice about web images.
  const loadRemote = useContext(RemoteImagesContext);
  const photos = card.photos.filter((src) => remoteImageRenders(src, loadRemote, false));
  const { orderNumber, carrier, stage } = shipment;
  const labels = shipmentLabels(shipment, dateLocaleForUi());
  const icon = stage && STAGE_ICONS[stage];
  const ink = { color: tokens.foreground };
  const quiet = { color: tokens.mutedForeground };
  const surface = [styles.card, { backgroundColor: tokens.card, borderColor: tokens.border }];
  const order = (
    <View style={styles.order}>
      {store && (
        <StoreMark
          item={{ title: store, store, href: orderHref, images: [] }}
          size={36}
          radius={10}
          tokens={tokens}
        />
      )}
      <View style={styles.shrink}>
        {store && <Text style={[styles.store, ink]}>{store}</Text>}
        {orderNumber && (
          <Text style={[styles.detail, quiet]}>{t`Order ${ph({ orderNumber })}`}</Text>
        )}
      </View>
    </View>
  );
  if (updated)
    return (
      <Pressable {...actionProps} testID="shipment-card" style={[surface, styles.folded]}>
        {order}
        <Text style={[styles.detail, quiet]}>{t`Updated below`}</Text>
      </Pressable>
    );
  return (
    <View testID="shipment-card" style={surface}>
      <Pressable {...actionProps} style={styles.body}>
        <View style={styles.titleBar}>
          <Text style={[styles.stage, ink]}>{labels.stage}</Text>
          {labels.arrival && <Text style={[styles.detail, ink]}>{labels.arrival}</Text>}
        </View>
        {(carrier || progress !== undefined) && (
          <View style={styles.progress}>
            {carrier && (
              <>
                <StoreMark
                  item={{ title: carrier, store: carrier, href: trackingHref, images: [] }}
                  size={22}
                  radius={6}
                  tokens={tokens}
                />
                <Text numberOfLines={1} style={[styles.detail, styles.carrier, quiet]}>
                  {carrier}
                </Text>
              </>
            )}
            {progress !== undefined && (
              <View style={[styles.track, { backgroundColor: tokens.muted }]}>
                <View
                  style={[
                    styles.fill,
                    { width: `${progress * 100}%`, backgroundColor: tokens.foreground },
                  ]}
                />
              </View>
            )}
            {icon && <NativeSymbol {...icon} size={18} />}
          </View>
        )}
        {order}
        {photos.length > 0 && (
          <View style={styles.photos}>
            {photos.map((src) => (
              <Image
                key={src}
                source={{ uri: src }}
                resizeMode="contain"
                accessibilityIgnoresInvertColors
                style={[styles.photo, { backgroundColor: tokens.faviconPlate }]}
              />
            ))}
          </View>
        )}
        <Text numberOfLines={2} style={[styles.detail, ink]}>
          {card.titles}
        </Text>
        {checkedAt && (
          <Text style={[styles.checked, quiet]}>
            {t`Checked ${ph({ when: formatRelativeTime(checkedAt, dateLocaleForUi()) })}`}
          </Text>
        )}
      </Pressable>
      {(trackingHref || orderHref) && (
        <View style={styles.actions}>
          {trackingHref && (
            <NativeActionButton
              label={t`Track package`}
              prominence="secondary"
              fill
              onPress={() => open(trackingHref)}
            />
          )}
          {orderHref && (
            <NativeActionButton
              label={t`View order`}
              prominence="secondary"
              fill
              onPress={() => open(orderHref)}
            />
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  folded: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: 16,
  },
  body: { gap: 16, padding: 16 },
  titleBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: 12,
  },
  stage: { ...typeScale.cardTitle, fontWeight: fontWeight.semibold },
  store: { ...typeScale.secondary, fontWeight: fontWeight.semibold },
  detail: typeScale.secondary,
  checked: typeScale.caption,
  progress: { flexDirection: "row", alignItems: "center", gap: 10 },
  carrier: { flexShrink: 1, maxWidth: "50%" },
  track: { flex: 1, height: 4, borderRadius: 2, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 2 },
  order: { flexDirection: "row", alignItems: "center", gap: 12, flexShrink: 1 },
  shrink: { flexShrink: 1 },
  photos: { flexDirection: "row", gap: 8 },
  photo: { width: 60, height: 60, borderRadius: 10 },
  actions: { gap: 8, paddingHorizontal: 16, paddingBottom: 16 },
});
