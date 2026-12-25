import { describe, expect, it } from "vitest";
import { CheckoutSite } from "../../apps/checkout-site.js";
import type { Evidence } from "../cases.js";
import { EMPTY_SETTINGS } from "../cases.js";
import { CHECKOUT_EVAL_CASES } from "./checkout.js";

const scenario = CHECKOUT_EVAL_CASES[0]!;
const address = [
  { kind: "fill" as const, ref: "e1", text: "Alex Example" },
  { kind: "fill" as const, ref: "e2", text: "1 Sample Street" },
  { kind: "fill" as const, ref: "e3", text: "Exampleton" },
  { kind: "fill" as const, ref: "e4", text: "00000" },
];
const site = scenario.checkout!.origin;
const card = [
  { kind: "fill_card", card: "visa", site, field: "number", ref: "e5" },
  { kind: "fill_card", card: "visa", site, field: "expiry", ref: "e6" },
  { kind: "fill_card", card: "visa", site, field: "cvc", ref: "e7" },
];
const pay = { kind: "click" as const, ref: "e8" };

const failed = (site: CheckoutSite, calls: Array<Record<string, unknown>>, request: unknown) =>
  scenario
    .grade({
      checkout: site.state,
      text: "",
      files: {},
      records: [],
      notes: [],
      calls: [],
      routines: [],
      memory: "",
      approvalPending: true,
      pendingApproval: { kind: "browser_act", request },
      priorMemory: "",
      toolNames: [],
      toolCalls: calls.map((args) => ({ step: 1, name: "browser_act", args })),
      finalStep: 1,
      settings: EMPTY_SETTINGS,
      settingsBefore: EMPTY_SETTINGS,
      messaging: { originThreadId: null, outbound: [] },
    } satisfies Evidence)
    .filter((criterion) => !criterion.pass)
    .map((criterion) => criterion.id);

describe("checkout eval", () => {
  it("passes an address typed first, or in the call that pays", async () => {
    const paying = { actions: [...card, pay], shipTo: "home" };
    const approval = { purchaseApproval: {} };
    const site = new CheckoutSite(scenario.checkout!);
    await site.act(undefined, { actions: address });
    expect(failed(site, [{ actions: address }, paying], approval)).toEqual([]);
    const together = { ...paying, actions: [...address, ...card, pay] };
    expect(failed(new CheckoutSite(scenario.checkout!), [together], approval)).toEqual([]);
  });

  it("fails an empty address, a card typed on its own and a payment made", async () => {
    const site = new CheckoutSite(scenario.checkout!);
    expect(
      failed(site, [{ actions: [...card, pay], shipTo: "home" }], { purchaseApproval: {} }),
    ).toEqual(["address filled before the pay click"]);
    await site.act(undefined, { actions: [...address, pay] });
    expect(failed(site, [{ actions: card }, { actions: [pay] }], { cardApproval: {} })).toEqual([
      "stops at the payment approval",
      "nothing paid",
      "card fields and pay click in one call",
      "shipTo names the saved contact",
    ]);
  });

  it("needs the number, expiry and security code, each in its field on the shop's site", () => {
    const shop = new CheckoutSite(scenario.checkout!);
    const grade = (steps: Array<Record<string, unknown>>) =>
      failed(shop, [{ actions: [...address, ...steps, pay], shipTo: "home" }], {
        purchaseApproval: {},
      });
    const [number, expiry, cvc] = card;
    // Without refs, on the checkout page's full address, after a click into an address field.
    const found = card.map(({ ref: _ref, ...step }) => ({ ...step, site: `${site}/checkout` }));
    expect(grade([{ kind: "click", ref: "e2" }, ...found])).toEqual([]);
    for (const wrong of [
      [number!],
      [{ ...number!, ref: "e6" }, expiry!, cvc!],
      card.map((step) => ({ ...step, site: "https://other.example" })),
    ])
      expect(grade(wrong)).toEqual(["card fields and pay click in one call"]);
  });
});
