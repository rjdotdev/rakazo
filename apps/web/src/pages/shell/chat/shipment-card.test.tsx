// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import type { ProductItem, Shipment } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShipmentCard } from "./shipment-card";

const items: ProductItem[] = [
  {
    title: "Trail tumbler",
    images: [],
    store: "Trail Supply",
    orderHref: "https://shop.example.test/orders/7",
  },
];
const checkedAt = "2026-12-24T08:00:00.000Z";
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
const render = (shipment: Shipment, updated = false) =>
  act(() =>
    root.render(
      <ShipmentCard items={items} checkedAt={checkedAt} shipment={shipment} updated={updated} />,
    ),
  );
const links = () => [...container.querySelectorAll("a")].map((a) => [a.textContent, a.href]);

it("shows the order's status and opens its links through the link confirmation", () => {
  const trackingHref = "https://track.example.test/7";
  render({
    orderNumber: "TS-1042",
    stage: "in_transit",
    arrival: "2026-12-29",
    carrier: "Parcel Post",
    trackingHref,
  });
  for (const text of ["In transit", "Dec 29", "Parcel Post", "Trail Supply", "TS-1042", "Checked"])
    expect(container.textContent).toContain(text);
  expect(links()).toEqual([
    ["Track package", trackingHref],
    ["View order", items[0]!.orderHref],
  ]);
  const click = new MouseEvent("click", { button: 0, bubbles: true, cancelable: true });
  act(() => container.querySelector("a")!.dispatchEvent(click));
  expect(click.defaultPrevented).toBe(true);
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
    "track.example.test",
  );
});

it("says a stage is unknown, and offers no stored link that is not HTTPS", () => {
  render({ trackingHref: "javascript:alert(1)" });
  expect(container.textContent).toContain("Status unknown");
  expect(container.textContent).not.toContain("Expected");
  expect(links().map(([label]) => label)).toEqual(["View order"]);
});

it("shows a cancelled order with no arrival date or progress", () => {
  render({ stage: "cancelled", arrival: "2026-12-29" });
  expect(container.textContent).toContain("Cancelled");
  expect(container.textContent).not.toContain("Dec 29");
  expect(container.querySelector('[style*="width"]')).toBeNull();
});

it("folds to the store and order number", () => {
  render({ orderNumber: "TS-1042", stage: "ordered" }, true);
  expect(container.textContent).toContain("Trail Supply");
  expect(container.textContent).toContain("TS-1042");
  expect(container.textContent).toContain("Updated below");
  expect(container.textContent).not.toContain("Ordered");
  expect(links()).toEqual([]);
});
