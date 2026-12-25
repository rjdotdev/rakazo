// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { Flight, FlightFare } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FlightCard } from "./flight-card";

const leg = (number: string, day: string) => ({
  segments: [
    {
      carrier: "British Airways",
      number,
      from: "JFK",
      to: "LHR",
      departs: `${day}T09:00:00`,
      arrives: `${day}T21:00:00`,
    },
  ],
});
const fares: FlightFare[] = [
  { inbound: leg("BA115", "2027-02-16"), price: { amount: 791, currency: "USD" } },
  { inbound: leg("BA117", "2027-02-16"), price: { amount: 827, currency: "USD" } },
];
const flight: Flight = {
  outbound: leg("BA182", "2027-02-09"),
  passengers: 1,
  checkedAt: "2026-12-24T17:32:00.000Z",
  fares,
};
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const show = (shown: Flight, onPick?: (fare: FlightFare) => void) =>
  act(() => root.render(<FlightCard flight={shown} onPick={onPick} />));
const dialog = () => document.querySelector('[role="dialog"]');
const buttons = (name: string) =>
  [...document.querySelectorAll("button")].filter((button) => button.textContent === name);
const openDetails = () =>
  act(() => container.querySelector<HTMLElement>("[data-testid=flight-card]")!.click());

it("asks for the return after the outbound and drafts the pair that was picked", () => {
  const onPick = vi.fn();
  show(flight, onPick);
  openDetails();
  expect(dialog()?.textContent).not.toContain("BA117");
  act(() => buttons("Select flight")[0]!.click());
  expect(onPick).not.toHaveBeenCalled();
  act(() => buttons("Select return")[1]!.click());
  expect(onPick).toHaveBeenCalledExactlyOnceWith(fares[1]);
});

it("drafts a one-way flight at once", () => {
  const onPick = vi.fn();
  const [{ price }] = fares as [FlightFare];
  show({ ...flight, fares: [{ price }] }, onPick);
  openDetails();
  act(() => buttons("Select flight")[0]!.click());
  expect(onPick).toHaveBeenCalledExactlyOnceWith({ price });
});

it("shows a reader who cannot write the returns with nothing to select", () => {
  show(flight);
  openDetails();
  expect(dialog()?.textContent).toContain("BA117");
  expect([...buttons("Select flight"), ...buttons("Select return")]).toEqual([]);
});

it("ignores the second click of a double click, which can land on a return not yet seen", () => {
  const onPick = vi.fn();
  show(flight, onPick);
  openDetails();
  act(() => buttons("Select flight")[0]!.click());
  const second = new MouseEvent("click", { bubbles: true, detail: 2 });
  act(() => void buttons("Select return")[0]!.dispatchEvent(second));
  expect(onPick).not.toHaveBeenCalled();
});
