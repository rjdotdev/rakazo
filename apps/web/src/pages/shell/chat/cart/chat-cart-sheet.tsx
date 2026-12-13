import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  RemoteImagesContext,
  remoteImageRenders,
  useLinkFavicon,
  useLinkPrompt,
} from "@rakazo/chat-ui/web";
import type { CartItem } from "@rakazo/contracts";
import { CART_MAX_QUANTITY } from "@rakazo/contracts";
import { cartStoreName, formatCartTotal, productLinkHref, summarizeCart } from "@rakazo/core";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@rakazo/ui-web";
import { cn } from "@rakazo/ui-web/lib/utils";
import { Minus, MoreHorizontal, Plus, ShoppingCart, Trash2, XCircle } from "lucide-react";
import { useContext, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "../../../../components/ConfirmDialog";
import { useChatCart } from "./chat-cart-context";

export function ChatCartSheet() {
  const { i18n, t } = useLingui();
  const cart = useChatCart();
  const contentRef = useRef<HTMLDivElement>(null);
  const linkDialog = useLinkPrompt(contentRef);
  const [confirmClear, setConfirmClear] = useState(false);
  const [checkingOut, setCheckingOut] = useState(false);
  const summary = useMemo(() => summarizeCart(cart?.items ?? []), [cart?.items]);

  if (!cart) return null;

  const itemCountLabel = plural(summary.totalQuantity, { one: "# item", other: "# items" });
  const storeCountLabel = plural(summary.storeCount, { one: "# store", other: "# stores" });
  const hasHeaderMenu =
    summary.totalQuantity > 0 &&
    Boolean(cart.clearCart || (summary.hasActiveCheckout && cart.cancelCheckout));

  async function handleCheckout() {
    if (!cart?.checkout || checkingOut) return;
    setCheckingOut(true);
    try {
      await cart.checkout();
    } finally {
      setCheckingOut(false);
    }
  }

  return (
    <>
      <Sheet open={cart.open} onOpenChange={cart.setOpen}>
        <SheetContent
          side="right"
          data-testid="chat-cart-sheet"
          className="gap-0 bg-dialog p-0 data-[side=right]:w-full sm:data-[side=right]:max-w-md"
        >
          <SheetHeader className="flex-row items-start justify-between gap-2 border-b border-border px-5 py-4 pe-12">
            <div className="min-w-0 flex-1 space-y-0.5">
              <SheetTitle>
                <Trans>Cart</Trans>
              </SheetTitle>
              {summary.totalQuantity > 0 ? (
                <SheetDescription>
                  {summary.storeCount > 1
                    ? t`${itemCountLabel} across ${storeCountLabel}`
                    : itemCountLabel}
                </SheetDescription>
              ) : null}
            </div>
            {hasHeaderMenu ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  data-testid="cart-header-menu-trigger"
                  aria-label={t`Cart actions`}
                  disabled={cart.busy || checkingOut}
                  render={<Button type="button" variant="ghost" size="icon-sm" />}
                >
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto min-w-44 whitespace-nowrap">
                  {summary.hasActiveCheckout && cart.cancelCheckout ? (
                    <DropdownMenuItem
                      data-testid="cart-cancel-checkout-item"
                      onClick={() => cart.cancelCheckout?.()}
                    >
                      <XCircle aria-hidden="true" />
                      <Trans>Cancel checkout</Trans>
                    </DropdownMenuItem>
                  ) : null}
                  {cart.clearCart ? (
                    <DropdownMenuItem
                      variant="destructive"
                      data-testid="cart-clear-item"
                      onClick={() => setConfirmClear(true)}
                    >
                      <Trash2 aria-hidden="true" />
                      <Trans>Clear cart</Trans>
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </SheetHeader>

          <div ref={contentRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-4">
            {summary.groups.length === 0 ? (
              <Empty className="my-auto">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <ShoppingCart aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>
                    <Trans>Your cart is empty</Trans>
                  </EmptyTitle>
                  <EmptyDescription>
                    <Trans>Add items from product cards to check out across stores.</Trans>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-4">
                {summary.groups.map((group) => {
                  const storeLabel = group.storeName ?? t`Other store`;
                  return (
                    <section
                      key={group.storeKey || "other"}
                      aria-label={storeLabel}
                      className="overflow-hidden rounded-xl border border-border bg-card"
                    >
                      <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                        <div className="flex min-w-0 items-center gap-2">
                          <CartStoreMark
                            store={group.storeName}
                            href={group.items[0]?.href}
                            className="size-5 rounded-md text-caption"
                          />
                          <span
                            className="truncate text-body font-medium text-foreground"
                            dir="auto"
                          >
                            {storeLabel}
                          </span>
                        </div>
                        {group.subtotal ? (
                          <span className="shrink-0 text-body-sm font-medium text-muted-foreground tabular-nums">
                            {formatCartTotal(group.subtotal, i18n.locale)}
                          </span>
                        ) : null}
                      </div>
                      <ul className="divide-y divide-border border-t border-border">
                        {group.items.map((item) => (
                          <CartItemRow
                            key={item.id}
                            item={item}
                            disabled={cart.busy || checkingOut}
                            onUpdateQuantity={cart.updateQuantity}
                            onRemove={cart.removeItem}
                          />
                        ))}
                      </ul>
                    </section>
                  );
                })}
              </div>
            )}
            {linkDialog}
          </div>

          {summary.totalQuantity > 0 ? (
            <SheetFooter className="gap-3 border-t border-border px-5 py-4">
              {summary.total ? (
                <div className="flex items-baseline justify-between gap-4">
                  <span className="text-body text-muted-foreground">
                    <Trans>Estimated total</Trans>
                  </span>
                  <span
                    data-testid="cart-estimated-total"
                    className="text-heading3 font-semibold text-foreground tabular-nums"
                  >
                    {formatCartTotal(summary.total, i18n.locale)}
                  </span>
                </div>
              ) : null}
              {summary.hasNeedsInput ? (
                <Button
                  type="button"
                  variant="default"
                  size="default"
                  data-testid="cart-return-to-chat-button"
                  onClick={() => cart.returnToChat()}
                  className="w-full"
                >
                  <Trans>Back to chat</Trans>
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="default"
                  size="default"
                  data-testid="cart-checkout-button"
                  disabled={!cart.checkout || cart.busy || checkingOut || summary.hasActiveCheckout}
                  onClick={() => void handleCheckout()}
                  className="w-full"
                >
                  {summary.hasActiveCheckout || checkingOut ? (
                    <Trans>Checking out…</Trans>
                  ) : (
                    <Trans>Checkout</Trans>
                  )}
                </Button>
              )}
            </SheetFooter>
          ) : null}
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={confirmClear}
        onCancel={() => setConfirmClear(false)}
        title={<Trans>Clear cart?</Trans>}
        description={<Trans>This removes every item from this chat's cart.</Trans>}
        confirmLabel={<Trans>Clear cart</Trans>}
        busy={cart.busy}
        onConfirm={() => {
          cart.clearCart?.();
          setConfirmClear(false);
        }}
      />
    </>
  );
}

function CartItemRow({
  item,
  disabled,
  onUpdateQuantity,
  onRemove,
}: {
  item: CartItem;
  disabled: boolean;
  onUpdateQuantity?: (itemId: string, quantity: number) => void;
  onRemove?: (itemId: string) => void;
}) {
  const { t } = useLingui();
  const loadRemote = useContext(RemoteImagesContext);
  const [imageFailed, setImageFailed] = useState(false);
  const safeHref = productLinkHref(item.href);
  const safeImage = productLinkHref(item.image);
  const showImage = Boolean(
    safeImage && !imageFailed && remoteImageRenders(safeImage, loadRemote, false),
  );
  const locked = disabled || item.checkoutStatus !== "idle";

  return (
    <li className="flex items-start gap-3 px-3.5 py-3">
      <div
        className={cn(
          "grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg border border-border",
          showImage ? "bg-favicon-plate p-1.5" : "bg-muted",
        )}
      >
        {showImage && safeImage ? (
          <img
            src={safeImage}
            alt=""
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            draggable={false}
            onError={() => setImageFailed(true)}
            className="size-full object-contain"
          />
        ) : (
          <CartStoreMark
            store={cartStoreName(item)}
            href={item.href}
            fallbackLetter={item.title}
            className="size-7 rounded-md text-body-sm"
          />
        )}
      </div>

      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-start justify-between gap-2">
          {safeHref ? (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              dir="auto"
              title={item.title}
              className="line-clamp-2 text-body font-medium text-foreground outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {item.title}
            </a>
          ) : (
            <span
              dir="auto"
              title={item.title}
              className="line-clamp-2 text-body font-medium text-foreground"
            >
              {item.title}
            </span>
          )}
          {onRemove ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label={t`Actions for ${item.title}`}
                disabled={locked}
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="shrink-0 text-muted-foreground"
                  />
                }
              >
                <MoreHorizontal className="size-3.5" aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto min-w-32 whitespace-nowrap">
                <DropdownMenuItem variant="destructive" onClick={() => onRemove(item.id)}>
                  <Trash2 aria-hidden="true" />
                  <Trans>Remove</Trans>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>

        {item.checkoutStatus === "needs_input" ? (
          <div className="flex items-center gap-1.5 text-label font-medium text-warning">
            <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
            <span>
              <Trans>Needs your input</Trans>
            </span>
          </div>
        ) : item.checkoutStatus === "checking_out" ? (
          <div className="text-label text-muted-foreground">
            <Trans>Checking out…</Trans>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-2 pt-0.5">
          <span className="truncate text-body-sm text-muted-foreground" dir="auto">
            {item.price ?? ""}
          </span>
          {onUpdateQuantity ? (
            <div className="flex shrink-0 items-center rounded-lg border border-border bg-background/60 p-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={locked || item.quantity <= 1}
                aria-label={t`Decrease quantity of ${item.title}`}
                onClick={() => onUpdateQuantity(item.id, item.quantity - 1)}
              >
                <Minus className="size-3.5" aria-hidden="true" />
              </Button>
              <output
                aria-label={t`Quantity ${item.quantity}`}
                className="min-w-6 text-center text-body-sm font-medium text-foreground tabular-nums"
              >
                {item.quantity}
              </output>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={locked || item.quantity >= CART_MAX_QUANTITY}
                aria-label={t`Increase quantity of ${item.title}`}
                onClick={() => onUpdateQuantity(item.id, item.quantity + 1)}
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function CartStoreMark({
  store,
  href,
  fallbackLetter,
  className,
}: {
  store?: string;
  href?: string;
  fallbackLetter?: string;
  className: string;
}) {
  const favicon = useLinkFavicon(href ?? "");
  if (favicon.icon) {
    return (
      <img
        src={favicon.icon}
        alt=""
        aria-hidden
        draggable={false}
        onLoad={(event) => {
          const image = event.currentTarget;
          if (image.naturalWidth <= 1 || image.naturalHeight <= 1) favicon.unusable();
        }}
        onError={favicon.unusable}
        className={cn("shrink-0 bg-favicon-plate object-contain p-0.5", className)}
      />
    );
  }
  const initial = Array.from(store ?? fallbackLetter ?? "?")[0];
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center bg-foreground/10 font-semibold text-muted-foreground uppercase",
        className,
      )}
    >
      {initial}
    </span>
  );
}
