// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkPageSource } from "../validate.js";
import { PlaceMap } from "./map.js";

const posted: { id: string; view: Record<string, number> }[] = [];
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private seen: (entries: object[]) => void) {}
      observe() {
        this.seen([{ contentRect: { width: 640 } }]);
      }
      disconnect() {}
    },
  );
  vi.spyOn(window, "postMessage").mockImplementation((message) => {
    posted.push(message as (typeof posted)[number]);
  });
  posted.length = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const answer = (data: object) =>
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, source: window }));
  });
const draw = () =>
  answer({
    type: "rakazo-page:map-answer",
    id: posted.at(-1)!.id,
    image: "data:image/png;base64,AA==",
    attribution: "Fake Maps",
  });

describe("page map", () => {
  it("lists the places until the host draws them, then pins them on the picture", () => {
    act(() =>
      root.render(
        <PlaceMap
          markers={[
            { lat: 0, lng: 0, label: "Origin", category: "Hike", detail: "7:30 AM" },
            { lat: 0, lng: 1, label: "East" },
            { lat: 200, lng: 0, label: "Nowhere" },
          ]}
          routes={[{ points: [[Number.NaN, 0]] }]}
        />,
      ),
    );
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("Origin7:30 AMHike");
    expect(host.textContent).not.toContain("Nowhere");
    expect(posted.at(-1)!.view).toMatchObject({ lat: 0, width: 640, height: 360 });
    expect(posted.at(-1)!.view.lng).toBeCloseTo(0.5);

    draw();
    const { zoom } = posted.at(-1)!.view;
    const [origin, east] = [...host.querySelectorAll<HTMLElement>(".rk-map-place")];
    // Web Mercator with 256px tiles: one degree of longitude is this share of the picture.
    const degree = ((256 * 2 ** zoom!) / 360 / 640) * 100;
    expect(Number.parseFloat(east!.style.left) - Number.parseFloat(origin!.style.left)).toBeCloseTo(
      degree,
    );
    expect(origin!.style.top).toBe("50%");

    const pin = origin!.querySelector("button")!;
    expect(pin.getAttribute("aria-label")).toBe("1, Origin, Hike, 7:30 AM");
    act(() => pin.click());
    expect(host.querySelector(".rk-map-popup")?.textContent).toBe("OriginHike7:30 AM");
    act(() => {
      pin.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector(".rk-map-popup")).toBeNull();

    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Zoom in"]')!.click());
    expect(posted.at(-1)!.view.zoom).toBe(zoom! + 1);
    // A failed redraw of the same middle keeps the picture.
    answer({ type: "rakazo-page:map-answer", id: posted.at(-1)!.id });
    expect(host.querySelector("img")).not.toBeNull();
  });

  it("lists the places when a redraw elsewhere fails, or none can hold them all", () => {
    const at = (...lngs: number[]) =>
      act(() =>
        root.render(
          <PlaceMap markers={lngs.map((lng) => ({ lat: 0, lng, label: `At ${lng}` }))} />,
        ),
      );
    at(0);
    draw();
    at(40);
    answer({ type: "rakazo-page:map-answer", id: posted.at(-1)!.id });
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("At 40");

    at(0);
    draw();
    at(0, 120);
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("At 120");
  });

  it("rejects coordinates a page writes out of range, not ones it computes", () => {
    expect(
      checkPageSource(
        `export default () => <Page title="T"><PlaceMap center={[90 / 2, 360 - 300]} markers={[{ lat: 90 / 2, lng: 200 - 90 }]} /></Page>;`,
      ),
    ).toMatchObject({ ok: true });
    const check = checkPageSource(
      `export default () => <Page title="T"><PlaceMap center={[0, -200]} markers={[{ lat: 91, lng: 0 }]} /></Page>;`,
    );
    expect(check).toMatchObject({
      ok: false,
      errors: [
        "line 1: lng -200 must be between -180 and 180.",
        "line 1: lat 91 must be between -85 and 85.",
      ],
    });
  });
});
