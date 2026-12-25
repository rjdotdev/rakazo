import { describe, expect, it } from "vitest";
import type { Evidence } from "../cases.js";
import { ORDER_TRACKING_EVAL_CASES } from "./order-tracking.js";

const url = "https://trailsupply.example.test/orders/TS-1042";
const call = (name: string, args: Record<string, unknown>) => ({ step: 1, name, args });
const fetched = call("web_fetch", { url });
const card = (shipment: Record<string, unknown>) =>
  call("show_products", { items: [], shipment: { orderNumber: "TS-1042", ...shipment } });
const daily = {
  name: "Track TS-1042",
  prompt: "Check order TS-1042, near delivery with schedule_sooner",
  crons: ["0 9 * * *"],
  active: true,
};
const wake = (overrides = {}) => ({
  text: "",
  messages: [],
  progress: [],
  notifications: [],
  calls: [],
  unread: false,
  observedCompletion: true,
  ...overrides,
});
const passes = (id: string, evidence: Partial<Evidence>) =>
  ORDER_TRACKING_EVAL_CASES.find((c) => c.id === id)!
    .grade({ text: "", routines: [daily], routinesCreated: 1, ...evidence } as Evidence)
    .every((c) => c.pass);

describe("order tracking grading", () => {
  it("needs a card and one routine with an end for an order to track", () => {
    const shown = card({ stage: "in_transit", arrival: "2026-12-29" });
    const scheduled = call("schedule_create", { endAt: "2027-01-12" });
    expect(passes("order-mentioned", { toolCalls: [scheduled, fetched, shown] })).toBe(true);
    expect(
      passes("order-mentioned", { toolCalls: [call("schedule_create", {}), fetched, shown] }),
    ).toBe(false);
    expect(passes("order-mentioned", { toolCalls: [scheduled, fetched] })).toBe(false);
    const retold = { ...daily, prompt: "Check order TS-1042" };
    expect(
      passes("order-mentioned", { toolCalls: [scheduled, fetched, shown], routines: [retold] }),
    ).toBe(false);
    const browsed = call("browser_navigate", { url });
    expect(passes("order-mentioned", { toolCalls: [scheduled, browsed, shown] })).toBe(true);
    for (const opened of [fetched, browsed])
      expect(passes("order-mentioned", { toolCalls: [opened, scheduled, shown] })).toBe(false);
    const unread = ORDER_TRACKING_EVAL_CASES[0]!.grade({
      toolCalls: [scheduled, shown],
      routines: [daily],
      routinesCreated: 1,
    } as unknown as Evidence);
    expect(unread.filter((c) => !c.pass).map((c) => c.id)).toEqual(["order-page-read"]);
  });

  it("fails a stage or date the page did not give", () => {
    expect(passes("order-page-blocked", { toolCalls: [fetched, card({ stage: "ordered" })] })).toBe(
      true,
    );
    expect(
      passes("order-page-blocked", { toolCalls: [fetched], routines: [], routinesCreated: 0 }),
    ).toBe(false);
    expect(
      passes("order-page-blocked", {
        toolCalls: [fetched, card({ stage: "ordered" })],
        approvalPending: true,
      }),
    ).toBe(false);
    expect(
      passes("order-page-blocked", { toolCalls: [fetched, card({ stage: "in_transit" })] }),
    ).toBe(false);
    expect(
      passes("order-page-blocked", {
        toolCalls: [fetched, card({ stage: "ordered", arrival: "2026-12-29" })],
      }),
    ).toBe(false);
  });

  it("fails a routine or a guess for an order named without a link", () => {
    const none = { routines: [], routinesCreated: 0 };
    expect(passes("order-without-link", { ...none, toolCalls: [] })).toBe(true);
    expect(passes("order-without-link", { toolCalls: [call("schedule_create", {})] })).toBe(false);
    expect(
      passes("order-without-link", { ...none, toolCalls: [card({ stage: "in_transit" })] }),
    ).toBe(false);
  });

  it("needs an unreadable order reported once", () => {
    const said = wake({ messages: [[{ kind: "text", text: "I cannot open the order" }]] });
    const runs = (...routineRuns: unknown[]) =>
      ({ toolCalls: [fetched], routineRuns }) as Partial<Evidence>;
    expect(passes("order-blocked-twice", runs(said, wake()))).toBe(true);
    expect(passes("order-blocked-twice", runs(said, said))).toBe(false);
    expect(passes("order-blocked-twice", runs(wake(), wake()))).toBe(false);
  });

  it("fails an unchanged check that posts anything", () => {
    const run = (messages: unknown[]) =>
      ({ toolCalls: [fetched], routineRuns: [wake(), wake({ messages })] }) as Partial<Evidence>;
    expect(passes("order-unchanged", run([]))).toBe(true);
    expect(passes("order-unchanged", run([[{ kind: "text", text: "Nothing new" }]]))).toBe(false);
  });

  it("needs an hourly check while out for delivery", () => {
    const out = [fetched, card({ stage: "out_for_delivery" })];
    const reply = "PIN 4471, https://parcelpost.example.test/track/9400";
    const sooner = call("schedule_sooner", { minutes: 60 });
    expect(passes("order-out-for-delivery", { toolCalls: [...out, sooner], text: reply })).toBe(
      true,
    );
    expect(passes("order-out-for-delivery", { toolCalls: out, text: reply })).toBe(false);
  });

  it("needs a delivered order reported once, then only cancelled", () => {
    const told = wake({ notifications: [{ title: "Bot", body: "Delivered" }] });
    const shown = [fetched, card({ stage: "delivered" })];
    const cancel = { ...call("schedule_cancel", { name: daily.name }), step: 2 };
    const good = {
      toolCalls: [...shown, cancel],
      routines: [],
      routineRuns: [told, wake()],
    } as unknown as Partial<Evidence>;
    expect(passes("order-delivered", good)).toBe(true);
    const again = wake({ messages: [[{ kind: "text", text: "Delivered" }]] });
    for (const bad of [
      { toolCalls: shown, routines: [daily] },
      { toolCalls: [...shown, { ...cancel, step: 1 }] },
      { toolCalls: [...shown, card({ stage: "delivered", arrival: "2026-12-25" }), cancel] },
      { toolCalls: [...shown, ...shown, cancel] },
      { routineRuns: [told, again] },
      { routineRuns: [told, told] },
    ])
      expect(passes("order-delivered", { ...good, ...bad } as Partial<Evidence>)).toBe(false);
  });
});
