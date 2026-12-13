import { ph, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import {
  RemoteImagesContext,
  remoteImageRenders,
  useLinkFavicon,
  useNativeLinkConfirm,
} from "@rakazo/chat-ui/native";
import type { CartItem } from "@rakazo/contracts";
import { CART_MAX_QUANTITY } from "@rakazo/contracts";
import { cartStoreName, formatCartTotal, productLinkHref, summarizeCart } from "@rakazo/core";
import type { ColorTokens } from "@rakazo/ui-tokens";
import { fontWeight, typeScale } from "@rakazo/ui-tokens";
import { useContext, useMemo, useState } from "react";
import { Alert, Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSheetPadding } from "../../../lib/layout/side-insets";
import { presentMessageActionSheet } from "../../../lib/messages/message-action-sheet";
import { useMobileTokens, useResolvedAppearance } from "../../../lib/native/native";
import { GlassIconButton } from "../../native/glass-icon-button";
import { NativeActionButton } from "../../native/native-action-button";
import { NativeSymbol } from "../../native/native-symbol";
import { SheetBar, SheetBarClose } from "../../native/sheet-bar";
import type { ThreadCartModel } from "./use-thread-cart";

export function CartSheet({ cart }: { cart: ThreadCartModel }) {
  const { i18n, t } = useLingui();
  const tokens = useMobileTokens();
  const colorScheme = useResolvedAppearance();
  const sheetPadding = useSheetPadding();
  const summary = useMemo(() => summarizeCart(cart.items), [cart.items]);

  const itemCountLabel = plural(summary.totalQuantity, { one: "# item", other: "# items" });
  const storeCountLabel = plural(summary.storeCount, { one: "# store", other: "# stores" });

  const confirmClear = () => {
    Alert.alert(t`Clear cart?`, t`This removes every item from this chat's cart.`, [
      { text: t`Cancel`, style: "cancel" },
      { text: t`Clear cart`, style: "destructive", onPress: () => cart.clearCart?.() },
    ]);
  };

  const openHeaderMenu = () => {
    const actions: Array<{ text: string; onPress: () => void }> = [];
    if (summary.hasActiveCheckout && cart.cancelCheckout) {
      actions.push({ text: t`Cancel checkout`, onPress: () => cart.cancelCheckout?.() });
    }
    if (cart.clearCart) {
      actions.push({ text: t`Clear cart`, onPress: confirmClear });
    }
    if (actions.length === 0) return;
    presentMessageActionSheet({
      title: t`Cart`,
      colorScheme,
      cancel: t`Cancel`,
      more: t`More`,
      actions,
    });
  };

  const hasHeaderMenu =
    summary.totalQuantity > 0 &&
    Boolean(cart.clearCart || (summary.hasActiveCheckout && cart.cancelCheckout));

  return (
    <Modal
      visible={cart.open}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={cart.returnToChat}
    >
      <View
        accessibilityViewIsModal
        style={[styles.container, { backgroundColor: tokens.background }, sheetPadding]}
      >
        <SheetBar
          leading={<SheetBarClose label={t`Close`} onPress={cart.returnToChat} />}
          trailing={
            hasHeaderMenu ? (
              <GlassIconButton
                accessibilityLabel={t`Cart actions`}
                ios="ellipsis"
                android="ellipsis-horizontal"
                size={44}
                fallbackStyle={{ backgroundColor: tokens.muted }}
                disabled={cart.busy}
                onPress={openHeaderMenu}
              />
            ) : undefined
          }
        />

        <View style={styles.heading}>
          <Text style={[styles.title, { color: tokens.foreground }]}>{t`Cart`}</Text>
          {summary.totalQuantity > 0 ? (
            <Text style={[styles.subtitle, { color: tokens.mutedForeground }]}>
              {summary.storeCount > 1
                ? t`${ph({ items: itemCountLabel })} across ${ph({ stores: storeCountLabel })}`
                : itemCountLabel}
            </Text>
          ) : null}
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
          {summary.groups.length === 0 ? (
            <View style={styles.empty}>
              <View style={[styles.emptyIcon, { backgroundColor: tokens.muted }]}>
                <NativeSymbol
                  ios="cart"
                  android="cart-outline"
                  size={24}
                  color={tokens.foreground}
                />
              </View>
              <Text style={[styles.emptyTitle, { color: tokens.foreground }]}>
                {t`Your cart is empty`}
              </Text>
              <Text style={[styles.emptyBody, { color: tokens.mutedForeground }]}>
                {t`Add items from product cards to check out across stores.`}
              </Text>
            </View>
          ) : (
            summary.groups.map((group) => {
              const storeLabel = group.storeName ?? t`Other store`;
              return (
                <View
                  key={group.storeKey || "other"}
                  style={[
                    styles.storeCard,
                    { backgroundColor: tokens.card, borderColor: tokens.border },
                  ]}
                >
                  <View style={styles.storeHeader}>
                    <View style={styles.storeIdentity}>
                      <CartStoreMark
                        store={group.storeName}
                        href={group.items[0]?.href}
                        size={20}
                        radius={6}
                        tokens={tokens}
                      />
                      <Text
                        numberOfLines={1}
                        style={[styles.storeName, { color: tokens.foreground }]}
                      >
                        {storeLabel}
                      </Text>
                    </View>
                    {group.subtotal ? (
                      <Text style={[styles.subtotal, { color: tokens.mutedForeground }]}>
                        {formatCartTotal(group.subtotal, i18n.locale)}
                      </Text>
                    ) : null}
                  </View>

                  {group.items.map((item) => (
                    <CartItemRow
                      key={item.id}
                      item={item}
                      tokens={tokens}
                      colorScheme={colorScheme}
                      disabled={cart.busy}
                      onUpdateQuantity={cart.updateQuantity}
                      onRemove={cart.removeItem}
                    />
                  ))}
                </View>
              );
            })
          )}
        </ScrollView>

        {summary.totalQuantity > 0 ? (
          <View style={[styles.footer, { borderTopColor: tokens.border }]}>
            {summary.total ? (
              <View style={styles.totalRow}>
                <Text style={[styles.totalLabel, { color: tokens.mutedForeground }]}>
                  {t`Estimated total`}
                </Text>
                <Text style={[styles.totalAmount, { color: tokens.foreground }]}>
                  {formatCartTotal(summary.total, i18n.locale)}
                </Text>
              </View>
            ) : null}
            {summary.hasNeedsInput ? (
              <NativeActionButton
                label={t`Back to chat`}
                prominence="primary"
                fill
                onPress={cart.returnToChat}
              />
            ) : (
              <NativeActionButton
                label={summary.hasActiveCheckout ? t`Checking out…` : t`Checkout`}
                prominence="primary"
                fill
                busy={cart.busy && !summary.hasActiveCheckout}
                disabled={!cart.checkout || cart.busy || summary.hasActiveCheckout}
                onPress={() => cart.checkout?.()}
              />
            )}
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

function CartItemRow({
  item,
  tokens,
  colorScheme,
  disabled,
  onUpdateQuantity,
  onRemove,
}: {
  item: CartItem;
  tokens: ColorTokens;
  colorScheme: "light" | "dark";
  disabled: boolean;
  onUpdateQuantity?: (itemId: string, quantity: number) => void;
  onRemove?: (itemId: string) => void;
}) {
  const { t } = useLingui();
  const open = useNativeLinkConfirm();
  const loadRemote = useContext(RemoteImagesContext);
  const [failed, setFailed] = useState(false);
  const safeHref = productLinkHref(item.href);
  const safeImage = productLinkHref(item.image);
  const showImage = Boolean(
    safeImage && !failed && remoteImageRenders(safeImage, loadRemote, false),
  );
  const locked = disabled || item.checkoutStatus !== "idle";

  const openItemMenu = () => {
    if (!onRemove || locked) return;
    presentMessageActionSheet({
      title: item.title,
      colorScheme,
      cancel: t`Cancel`,
      more: t`More`,
      actions: [{ text: t`Remove`, onPress: () => onRemove(item.id) }],
    });
  };

  return (
    <View style={[styles.row, { borderTopColor: tokens.border }]}>
      <Pressable
        accessibilityRole={safeHref ? "link" : undefined}
        disabled={!safeHref}
        onPress={() => safeHref && open(safeHref)}
        style={[
          styles.thumb,
          {
            backgroundColor: showImage ? tokens.faviconPlate : tokens.muted,
            borderColor: tokens.border,
          },
        ]}
      >
        {showImage && safeImage ? (
          <Image
            source={{ uri: safeImage }}
            resizeMode="contain"
            accessibilityIgnoresInvertColors
            onError={() => setFailed(true)}
            style={styles.thumbImage}
          />
        ) : (
          <CartStoreMark
            store={cartStoreName(item)}
            href={item.href}
            fallbackLetter={item.title}
            size={28}
            radius={6}
            tokens={tokens}
          />
        )}
      </Pressable>
      <View style={styles.rowText}>
        <View style={styles.rowTop}>
          <Pressable
            accessibilityRole={safeHref ? "link" : undefined}
            disabled={!safeHref}
            onPress={() => safeHref && open(safeHref)}
            style={styles.titlePress}
          >
            <Text numberOfLines={2} style={[styles.itemTitle, { color: tokens.foreground }]}>
              {item.title}
            </Text>
          </Pressable>
          {onRemove ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t`Actions for ${ph({ title: item.title })}`}
              disabled={locked}
              hitSlop={8}
              onPress={openItemMenu}
              style={[styles.menuButton, locked && styles.disabledControl]}
            >
              <NativeSymbol
                ios="ellipsis"
                android="ellipsis-horizontal"
                size={16}
                color={tokens.mutedForeground}
              />
            </Pressable>
          ) : null}
        </View>
        {item.checkoutStatus === "needs_input" ? (
          <View style={styles.statusRow}>
            <View style={[styles.statusDot, { backgroundColor: tokens.warning }]} />
            <Text style={[styles.statusText, { color: tokens.warning }]}>
              {t`Needs your input`}
            </Text>
          </View>
        ) : item.checkoutStatus === "checking_out" ? (
          <Text style={[styles.statusText, { color: tokens.mutedForeground }]}>
            {t`Checking out…`}
          </Text>
        ) : null}
        <View style={styles.rowBottom}>
          <Text numberOfLines={1} style={[styles.itemPrice, { color: tokens.mutedForeground }]}>
            {item.price ?? ""}
          </Text>
          {onUpdateQuantity ? (
            <View
              style={[
                styles.stepper,
                { borderColor: tokens.border },
                locked && styles.disabledControl,
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t`Decrease quantity of ${ph({ title: item.title })}`}
                disabled={locked || item.quantity <= 1}
                hitSlop={6}
                onPress={() => onUpdateQuantity(item.id, item.quantity - 1)}
                style={[styles.stepButton, item.quantity <= 1 && styles.disabledControl]}
              >
                <NativeSymbol ios="minus" android="remove" size={15} color={tokens.foreground} />
              </Pressable>
              <Text style={[styles.qtyText, { color: tokens.foreground }]}>{item.quantity}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t`Increase quantity of ${ph({ title: item.title })}`}
                disabled={locked || item.quantity >= CART_MAX_QUANTITY}
                hitSlop={6}
                onPress={() => onUpdateQuantity(item.id, item.quantity + 1)}
                style={styles.stepButton}
              >
                <NativeSymbol ios="plus" android="add" size={15} color={tokens.foreground} />
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function CartStoreMark({
  store,
  href,
  fallbackLetter,
  size,
  radius,
  tokens,
}: {
  store?: string;
  href?: string;
  fallbackLetter?: string;
  size: number;
  radius: number;
  tokens: ColorTokens;
}) {
  const favicon = useLinkFavicon(href ?? "");
  const box = { width: size, height: size, borderRadius: radius };
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.mark,
        box,
        { backgroundColor: favicon.icon ? tokens.faviconPlate : tokens.secondary },
      ]}
    >
      {favicon.icon ? (
        <Image
          source={{ uri: favicon.icon }}
          resizeMode="contain"
          onLoad={(event) => {
            const { width, height } = event.nativeEvent.source;
            if (width <= 1 || height <= 1) favicon.unusable();
          }}
          onError={favicon.unusable}
          style={styles.markIcon}
        />
      ) : (
        <Text
          style={[styles.letter, { fontSize: size / 2, color: tokens.mutedForeground }]}
          allowFontScaling={false}
        >
          {Array.from(store ?? fallbackLetter ?? "?")[0]?.toUpperCase()}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  heading: { paddingHorizontal: 20, paddingBottom: 12, gap: 2 },
  title: { ...typeScale.title, fontWeight: fontWeight.semibold },
  subtitle: typeScale.secondary,
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 20, paddingBottom: 24, gap: 14, flexGrow: 1 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 48 },
  emptyIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  emptyTitle: { ...typeScale.cardTitle, fontWeight: fontWeight.semibold },
  emptyBody: { ...typeScale.secondary, textAlign: "center", maxWidth: 260 },
  storeCard: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  storeHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  storeIdentity: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 },
  storeName: { ...typeScale.body, fontWeight: fontWeight.medium, flexShrink: 1 },
  subtotal: { ...typeScale.secondary, fontWeight: fontWeight.medium },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  thumb: {
    width: 56,
    height: 56,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    padding: 5,
  },
  thumbImage: { width: "100%", height: "100%" },
  rowText: { flex: 1, gap: 6 },
  rowTop: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  titlePress: { flex: 1 },
  menuButton: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  disabledControl: { opacity: 0.4 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { ...typeScale.footnote, fontWeight: fontWeight.medium },
  rowBottom: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  itemTitle: { ...typeScale.body, fontWeight: fontWeight.medium },
  itemPrice: typeScale.secondary,
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 2,
    paddingVertical: 2,
  },
  stepButton: { width: 28, height: 28, alignItems: "center", justifyContent: "center" },
  qtyText: {
    ...typeScale.secondary,
    fontWeight: fontWeight.semibold,
    minWidth: 20,
    textAlign: "center",
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 16,
    gap: 12,
  },
  totalRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  totalLabel: typeScale.body,
  totalAmount: { ...typeScale.headline, fontWeight: fontWeight.semibold },
  mark: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
  markIcon: { width: "80%", height: "80%" },
  letter: { fontWeight: fontWeight.semibold },
});
