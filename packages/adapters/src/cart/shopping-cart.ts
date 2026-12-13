import { purchasePollJob } from "@rakazo/adapter-kit";
import type { ThreadCart } from "@rakazo/contracts";
import {
  ClientError,
  cloudAgentHttpsUrl,
  containsSecret,
  flatProductText,
  formatCartTotal,
  redactSecrets,
  stripDirectionalControls,
  summarizeCart,
} from "@rakazo/core";
import {
  addThreadCartItem,
  cancelThreadCartCheckout,
  clearThreadCart,
  completeThreadCartItems,
  listPaidCartItemsForCheckout,
  listThreadCart,
  removeThreadCartItem,
  updateThreadCartCheckoutStatus,
  updateThreadCartItem,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging/best-effort";
import { z } from "zod";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import { ShoppingCartInputSchema } from "./shopping-cart.tool-definition.js";

const INVISIBLE_TEXT = /^[\u200B-\u200D\u2060\uFEFF]+$/;

function formatCartForModel(
  cart: ThreadCart,
  extra?: {
    alreadyPaidInCheckout?: Array<{ itemId: string; title: string; store?: string }>;
    completedIds?: string[];
    alreadyPaidIds?: string[];
  },
) {
  const summary = summarizeCart(cart.items);
  return {
    totalQuantity: summary.totalQuantity,
    storeCount: summary.storeCount,
    checkoutActive: summary.hasActiveCheckout,
    needsInput: summary.hasNeedsInput,
    ...(summary.total
      ? {
          estimatedTotal: formatCartTotal(summary.total, "en"),
          totalComplete: summary.total.complete,
        }
      : {}),
    ...(extra?.completedIds ? { completedIds: extra.completedIds } : {}),
    ...(extra?.alreadyPaidIds?.length ? { alreadyPaidIds: extra.alreadyPaidIds } : {}),
    ...(extra?.alreadyPaidInCheckout?.length
      ? { alreadyPaidInCheckout: extra.alreadyPaidInCheckout }
      : {}),
    stores: summary.groups.map((group) => ({
      store: group.storeName ?? "Other store",
      itemCount: group.itemCount,
      ...(group.subtotal
        ? {
            subtotal: formatCartTotal(group.subtotal, "en"),
            subtotalComplete: group.subtotal.complete,
          }
        : {}),
      items: group.items.map((item) => ({
        itemId: item.id,
        title: item.title,
        quantity: item.quantity,
        checkoutStatus: item.checkoutStatus,
        ...(item.price ? { price: item.price } : {}),
        ...(item.href ? { href: item.href } : {}),
      })),
    })),
  };
}

function cleanText(value: string | undefined, secrets: string[]): string | undefined {
  const text = flatProductText(value && redactSecrets(value, secrets));
  return text && !INVISIBLE_TEXT.test(text) ? redactSecrets(text, secrets) : undefined;
}

function cleanUrl(raw: string | undefined, secrets: string[]): string | undefined {
  if (!raw) return undefined;
  const stripped = stripDirectionalControls(raw);
  if (redactSecrets(stripped, secrets) !== stripped || !cloudAgentHttpsUrl(raw)) return undefined;
  const url = new URL(raw);
  if (containsSecret([url.href, url.host, url.pathname, url.search, url.hash], secrets)) {
    return undefined;
  }
  return url.href.length <= 2_048 ? url.href : undefined;
}

export async function runShoppingCartTool(ctx: RunContext, call: ToolCall) {
  const parsed = ShoppingCartInputSchema.safeParse(call.args);
  if (!parsed.success) return call.finish({ error: z.prettifyError(parsed.error) });
  const input = parsed.data;
  const { deps, run, secrets } = ctx;

  const notifyCartChanged = () =>
    deps.events.publishSpaceChange
      ? bestEffort("publish cart change", deps.events.publishSpaceChange(run.spaceId, "cart"))
      : Promise.resolve();

  try {
    if (input.action === "view") {
      const cart = await listThreadCart(deps.prisma, run.threadId);
      const activeCheckoutId = cart.items.find((item) => item.checkoutId)?.checkoutId;
      const alreadyPaidInCheckout = activeCheckoutId
        ? await listPaidCartItemsForCheckout(deps.prisma, run.threadId, activeCheckoutId)
        : undefined;
      return call.finish(formatCartForModel(cart, { alreadyPaidInCheckout }));
    }

    if (input.action === "add") {
      const title = cleanText(input.title, secrets);
      if (!title) return call.finish({ error: "add requires a non-empty title." });
      const href = cleanUrl(input.href, secrets);
      if (input.href?.trim() && !href) {
        return call.finish({ error: "Product link must be a safe HTTPS address without secrets." });
      }
      const image = cleanUrl(input.image, secrets);
      const store = cleanText(input.store, secrets);
      const price = cleanText(input.price, secrets);
      const quantity = input.quantity === undefined ? 1 : input.quantity;
      if (quantity < 1) {
        return call.finish({ error: "add requires quantity of at least 1." });
      }
      if (containsSecret([title, store ?? "", price ?? "", href ?? ""], secrets)) {
        return call.finish({ error: "Cart item text contains a secret and cannot be saved." });
      }
      const cart = await addThreadCartItem(deps.prisma, {
        spaceId: run.spaceId,
        threadId: run.threadId,
        item: {
          title,
          ...(store ? { store } : {}),
          ...(price ? { price } : {}),
          ...(href ? { href } : {}),
          ...(image ? { image } : {}),
          quantity,
        },
      });
      await notifyCartChanged();
      return call.finish(formatCartForModel(cart));
    }

    if (input.action === "update") {
      if (!input.itemId) return call.finish({ error: "update requires itemId." });
      if (input.quantity === undefined) return call.finish({ error: "update requires quantity." });
      const cart = await updateThreadCartItem(deps.prisma, {
        threadId: run.threadId,
        itemId: input.itemId,
        quantity: input.quantity,
      });
      await notifyCartChanged();
      return call.finish(formatCartForModel(cart));
    }

    if (input.action === "remove") {
      if (!input.itemId) return call.finish({ error: "remove requires itemId." });
      const cart = await removeThreadCartItem(deps.prisma, {
        threadId: run.threadId,
        itemId: input.itemId,
      });
      await notifyCartChanged();
      return call.finish(formatCartForModel(cart));
    }

    if (input.action === "set_checkout_status") {
      if (!input.checkoutStatus) {
        return call.finish({ error: "set_checkout_status requires checkoutStatus." });
      }
      const cart = await updateThreadCartCheckoutStatus(deps.prisma, {
        threadId: run.threadId,
        checkoutStatus: input.checkoutStatus,
        ...(input.itemIds ? { itemIds: input.itemIds } : {}),
      });
      await notifyCartChanged();
      return call.finish(formatCartForModel(cart));
    }

    if (input.action === "complete_items") {
      if (!input.itemIds?.length) {
        return call.finish({ error: "complete_items requires itemIds." });
      }
      const result = await completeThreadCartItems(deps.prisma, {
        threadId: run.threadId,
        itemIds: input.itemIds,
      });
      await notifyCartChanged();
      return call.finish(
        formatCartForModel(result.cart, {
          completedIds: result.completedIds,
          alreadyPaidIds: result.alreadyPaidIds,
        }),
      );
    }

    if (input.action === "cancel_checkout") {
      const { cart, canceledPurchaseIds } = await cancelThreadCartCheckout(deps.prisma, {
        threadId: run.threadId,
      });
      if (deps.jobs) {
        await Promise.all(
          canceledPurchaseIds.map((purchaseId) => {
            const key = purchasePollJob(purchaseId).replaceKey;
            return key
              ? bestEffort("cancel purchase poll", deps.jobs.cancel(key))
              : Promise.resolve();
          }),
        );
      }
      await notifyCartChanged();
      return call.finish(formatCartForModel(cart));
    }

    const cart = await clearThreadCart(deps.prisma, { threadId: run.threadId });
    await notifyCartChanged();
    return call.finish(formatCartForModel(cart));
  } catch (error) {
    if (error instanceof ClientError) return call.finish({ error: error.message });
    throw error;
  }
}
