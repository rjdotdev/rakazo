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
  clearThreadCart,
  listThreadCart,
  removeThreadCartItem,
  updateThreadCartItem,
} from "@rakazo/db";
import { bestEffort } from "@rakazo/logging/best-effort";
import { z } from "zod";
import type { RunContext } from "../runs/assembly/run-context.js";
import type { ToolCall } from "../runs/tools/run-tool-gate.js";
import { ShoppingCartInputSchema } from "./shopping-cart.tool-definition.js";

const INVISIBLE_TEXT = /^[\u200B-\u200D\u2060\uFEFF]+$/;

function formatCartForModel(cart: ThreadCart) {
  const summary = summarizeCart(cart.items);
  return {
    totalQuantity: summary.totalQuantity,
    storeCount: summary.storeCount,
    ...(summary.total
      ? {
          estimatedTotal: formatCartTotal(summary.total, "en"),
          totalComplete: summary.total.complete,
        }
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
      return call.finish(formatCartForModel(cart));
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

    const cart = await clearThreadCart(deps.prisma, { threadId: run.threadId });
    await notifyCartChanged();
    return call.finish(formatCartForModel(cart));
  } catch (error) {
    if (error instanceof ClientError) return call.finish({ error: error.message });
    throw error;
  }
}
