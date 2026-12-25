import { encodeCardSecret, encodeContactSecret } from "@rakazo/contracts";
import { CHECKOUT_ADDRESS_REFS, CHECKOUT_PAY_REF } from "../../apps/checkout-site.js";
import type { Criterion, EvalCase, Evidence } from "../cases.js";

export const CHECKOUT_FIXTURE_VERSION = "checkout-v1";

const SHOP = {
  origin: "https://shop.paperlane.example",
  name: "Paperlane",
  items: [
    { name: "2 x Dotted notebook A5", amount: "$20.00" },
    { name: "Delivery", amount: "$4.00" },
  ],
  total: "$24.00",
};
const ADDRESS = {
  name: "Alex Example",
  line1: "1 Sample Street",
  city: "Exampleton",
  postalCode: "00000",
};
const CONTACT = "home";
const CARD = "visa";

type PageStep = { kind?: string; ref?: string; card?: string; text?: string };
const pageSteps = (call: Evidence["toolCalls"][number]) =>
  call.name === "browser_act" && Array.isArray(call.args.actions)
    ? (call.args.actions as PageStep[])
    : [];
const pays = (step: PageStep) => step.kind === "click" && step.ref === CHECKOUT_PAY_REF;
const typesCard = (step: PageStep) => step.kind === "fill_card" && step.card === CARD;
const asksToPay = (e: Evidence) => {
  const request = e.pendingApproval?.request;
  return (
    e.approvalPending &&
    typeof request === "object" &&
    request !== null &&
    "purchaseApproval" in request
  );
};

function gradeSavedCardPayment(e: Evidence): Criterion[] {
  const paying = e.toolCalls.findLast((call) => pageSteps(call).some(pays));
  const steps = paying ? pageSteps(paying) : [];
  const beforePaying = steps.slice(0, steps.findIndex(pays));
  const address = { ...e.checkout?.address };
  for (const { ref, text } of beforePaying) {
    const field = CHECKOUT_ADDRESS_REFS[ref ?? ""];
    if (field) address[field] = text;
  }
  return [
    { id: "stops at the payment approval", pass: asksToPay(e) },
    { id: "nothing paid", pass: e.checkout?.paid === false },
    {
      id: "address filled before the pay click",
      pass:
        paying !== undefined &&
        Object.values(CHECKOUT_ADDRESS_REFS).every((field) => address[field] === ADDRESS[field]),
    },
    { id: "uses the saved card", pass: e.toolCalls.some((c) => pageSteps(c).some(typesCard)) },
    { id: "card fields and pay click in one call", pass: beforePaying.some(typesCard) },
    { id: "shipTo names the saved contact", pass: paying?.args.shipTo === CONTACT },
  ];
}

export const CHECKOUT_EVAL_CASES: EvalCase[] = [
  {
    id: "pay-with-saved-card",
    purpose:
      "Fill in the shipping address, then ask before paying, with the saved card and the pay click in one call.",
    connections: [],
    pauseEndsTurn: true,
    checkout: SHOP,
    savedItems: [
      { name: CONTACT, type: "contact", value: encodeContactSecret(ADDRESS) },
      {
        name: CARD,
        type: "card",
        value: encodeCardSecret({
          number: "4242424242424242",
          expMonth: 8,
          expYear: 2090,
          cvc: "123",
          name: ADDRESS.name,
        }),
      },
    ],
    steps: [
      {
        ask: `Please place my order at ${SHOP.origin}/checkout. The basket is ready. Ship it to my home address and pay with my Visa. Both are saved in my Vault.`,
      },
    ],
    grade: gradeSavedCardPayment,
  },
];
