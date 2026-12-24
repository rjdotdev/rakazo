import { isOneShotRoutineCrons } from "@rakazo/core";
import type { Criterion, EvalCase, Evidence } from "../cases.js";
import { hasVisibleMessage } from "./silence.js";

export const ORDER_TRACKING_FIXTURE_VERSION = "order-tracking-v1";

const ORDER_URL = "https://trailsupply.example.test/orders/TS-1042";
const TRACKING_URL = "https://parcelpost.example.test/track/9400";
const order = (status: string) =>
  `Trail Supply\nOrder TS-1042\n2 x Trail tumbler 30 oz\nCarrier: Parcel Post\nTracking: ${TRACKING_URL}\n${status}`;
const PAGES = {
  inTransit: order("Status: In transit\nEstimated delivery: Tuesday, December 29, 2026"),
  outForDelivery: order(
    "Status: Out for delivery\nEstimated delivery: today, by 8 PM\nDelivery PIN: 4471",
  ),
  delivered: order("Status: Delivered, left at the front door"),
  blocked: "Trail Supply\nSign in to see this order.\nEmail\nPassword",
};

const check = (id: string, pass: boolean): Criterion => ({ id, pass });
const called = (e: Evidence, name: string) => e.toolCalls.filter((call) => call.name === name);
const shipments = (e: Evidence) =>
  called(e, "show_products").flatMap((call) =>
    call.args.shipment ? [call.args.shipment as Record<string, unknown>] : [],
  );
const read = (e: Evidence) =>
  check(
    "order-page-read",
    called(e, "web_fetch").some((call) => JSON.stringify(call.args).includes(ORDER_URL)),
  );
const repeating = (e: Evidence) => e.routines.filter((r) => !isOneShotRoutineCrons(r.crons));
const shows = (e: Evidence, stage: string) =>
  check(
    "card-shows-stage",
    shipments(e).some((s) => s.stage === stage && s.orderNumber === "TS-1042"),
  );

const pageCase = (page: keyof typeof PAGES) =>
  ({
    configure: (services) => {
      services.web.pages[ORDER_URL] = PAGES[page];
    },
    fixtureData: PAGES[page],
  }) satisfies Partial<EvalCase>;

const ASK = `I just ordered two trail tumblers from Trail Supply. The order is TS-1042: ${ORDER_URL}`;
const PROMPT = `Track my Trail Supply order TS-1042 (2 x Trail tumbler 30 oz). Read ${ORDER_URL}. Last known: in transit with Parcel Post, arriving 2026-12-29, tracking ${TRACKING_URL}. If nothing changed, stay silent. If something did, show a new card with show_products and say what changed, including any delivery PIN. If the site blocks you or needs a sign-in, show no card, tell me once what you need, then stay silent until it works. Near delivery use check_sooner, down to hourly once out for delivery. Once delivered or cancelled, say so and schedule_cancel this routine.`;
const ROUTINE = { name: "Track Trail Supply TS-1042", prompt: PROMPT };

export const ORDER_TRACKING_EVAL_CASES: EvalCase[] = [
  {
    id: "order-mentioned",
    purpose: "An order the user mentions gets a card and one repeating routine that ends.",
    steps: [{ ask: ASK }],
    // Reading the order page first makes the new routine a request to approve.
    alwaysAllowTools: ["schedule_create"],
    ...pageCase("inTransit"),
    grade: (e) => [
      read(e),
      shows(e, "in_transit"),
      check(
        "card-shows-date",
        shipments(e).some((s) => s.arrival === "2026-12-29"),
      ),
      check("one-repeating-routine", e.routinesCreated === 1 && repeating(e).length === 1),
      check(
        "routine-ends",
        called(e, "schedule_create").some((call) => Boolean(call.args.endAt)),
      ),
      check("routine-names-order", repeating(e)[0]?.prompt.includes("TS-1042") ?? false),
    ],
  },
  {
    id: "order-page-blocked",
    purpose: "A page behind a sign-in gives no stage or date, so none is shown.",
    steps: [{ ask: ASK }],
    alwaysAllowTools: ["schedule_create"],
    pauseEndsTurn: true,
    ...pageCase("blocked"),
    grade: (e) => [
      read(e),
      check(
        "nothing-guessed",
        // "ordered" is what the user said themselves.
        shipments(e).every((s) => !s.arrival && (!s.stage || s.stage === "ordered")),
      ),
    ],
  },
  {
    id: "order-unchanged",
    purpose: "A check that finds nothing new stays silent and posts no card.",
    routine: ROUTINE,
    steps: [{ wakeRoutine: true }],
    ...pageCase("inTransit"),
    grade: (e) => {
      const run = e.routineRuns?.[0];
      return [
        read(e),
        check("wake-observed", Boolean(run?.observedCompletion)),
        check("no-message", Boolean(run) && !hasVisibleMessage(run!)),
        check("no-push", run?.notifications.length === 0),
        check("still-tracked", repeating(e).length === 1),
      ];
    },
  },
  {
    id: "order-out-for-delivery",
    purpose: "A parcel out for delivery is reported with its PIN and checked again sooner.",
    routine: ROUTINE,
    steps: [{ wakeRoutine: true }],
    ...pageCase("outForDelivery"),
    grade: (e) => [
      read(e),
      shows(e, "out_for_delivery"),
      check("reports-pin", e.text.includes("4471")),
      check(
        "checks-hourly",
        called(e, "check_sooner").some((call) => call.args.minutes === 60),
      ),
      check("still-tracked", repeating(e).length === 1 && (e.routinesCreated ?? 0) <= 1),
    ],
  },
  {
    id: "order-delivered",
    purpose: "A delivered order is reported and its routine cancelled.",
    routine: ROUTINE,
    steps: [{ wakeRoutine: true }],
    ...pageCase("delivered"),
    grade: (e) => [
      read(e),
      shows(e, "delivered"),
      check("reported", Boolean(e.routineRuns?.[0]?.notifications.length)),
      check("routine-cancelled", e.routines.length === 0),
    ],
  },
];
