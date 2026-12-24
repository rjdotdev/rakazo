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
  prompt: "Check order TS-1042",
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
  it("needs a card and one routine with an end for a mentioned order", () => {
    const shown = card({ stage: "in_transit", arrival: "2026-12-29" });
    const scheduled = call("schedule_create", { endAt: "2027-01-12" });
    expect(passes("order-mentioned", { toolCalls: [fetched, shown, scheduled] })).toBe(true);
    expect(
      passes("order-mentioned", { toolCalls: [fetched, shown, call("schedule_create", {})] }),
    ).toBe(false);
    expect(passes("order-mentioned", { toolCalls: [fetched, scheduled] })).toBe(false);
  });

  it("fails a stage or date the page did not give", () => {
    expect(passes("order-page-blocked", { toolCalls: [fetched, card({})] })).toBe(true);
    expect(
      passes("order-page-blocked", { toolCalls: [fetched, card({ stage: "in_transit" })] }),
    ).toBe(false);
    expect(
      passes("order-page-blocked", { toolCalls: [fetched, card({ arrival: "2026-12-29" })] }),
    ).toBe(false);
  });

  it("fails an unchanged check that posts anything", () => {
    const run = (messages: unknown[]) =>
      ({ toolCalls: [fetched], routineRuns: [wake({ messages })] }) as Partial<Evidence>;
    expect(passes("order-unchanged", run([]))).toBe(true);
    expect(passes("order-unchanged", run([[{ kind: "text", text: "Nothing new" }]]))).toBe(false);
  });

  it("needs an hourly check while out for delivery, and none after delivery", () => {
    const out = [fetched, card({ stage: "out_for_delivery" })];
    const sooner = call("check_sooner", { minutes: 60 });
    expect(
      passes("order-out-for-delivery", { toolCalls: [...out, sooner], text: "PIN 4471" }),
    ).toBe(true);
    expect(passes("order-out-for-delivery", { toolCalls: out, text: "PIN 4471" })).toBe(false);
    const done = {
      toolCalls: [fetched, card({ stage: "delivered" })],
      routineRuns: [wake({ notifications: [{ title: "Bot", body: "Delivered" }] })],
    } as Partial<Evidence>;
    expect(passes("order-delivered", { ...done, routines: [] })).toBe(true);
    expect(passes("order-delivered", done)).toBe(false);
  });
});
