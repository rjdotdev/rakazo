import type { MessageBlock, MoneyBlock } from "@rakazo/contracts";
import { lazyComponent } from "../../../../lib/platform/preload-recovery";

let card: typeof import("./money-card") | undefined;

/** The card's file, which also writes its text, loads when a card first shows. */
export async function loadMoneyCard() {
  card = await import("./money-card");
  return card;
}

export const MoneyCard = lazyComponent(() => loadMoneyCard().then((module) => module.MoneyCard));

/** Whether these blocks hold a money card whose text cannot be written yet. */
export const awaitsMoneyCard = (blocks: readonly MessageBlock[]) =>
  !card && blocks.some((block) => block.kind === "money");

export const moneyText = (block: MoneyBlock) => card?.moneyTextLines(block) ?? [];
