// @vitest-environment jsdom
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDrawn } from "./use-drawn";

let root: Root;
let shown: number;
function Card(props: { month?: number; still?: boolean; messageId?: string }) {
  shown = useDrawn(props.month ?? 0, props.still ?? false, props.messageId);
  return null;
}
const open = (card: React.ReactNode) => {
  root = createRoot(document.createElement("div"));
  act(() => root.render(card));
};
const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("draws a message's card once, also when it left the screen halfway, and each new month", () => {
  open(<Card messageId="m1" />);
  expect(shown).toBe(0);
  pass(300);
  expect(shown).toBeGreaterThan(0);
  expect(shown).toBeLessThan(1);
  act(() => root.unmount());

  open(<Card messageId="m1" />);
  expect(shown).toBe(0);
  pass(1000);
  expect(shown).toBe(1);
  act(() => root.unmount());

  open(<Card messageId="m1" />);
  expect(shown).toBe(1);
  act(() => root.render(<Card messageId="m1" month={1} />));
  expect(shown).toBe(0);
  pass(1000);
  expect(shown).toBe(1);
});

it("stands still with reduced motion, and in a full view until its month changes", () => {
  open(<Card messageId="m2" still />);
  expect(shown).toBe(1);
  act(() => root.unmount());
  open(<Card />);
  expect(shown).toBe(1);
});
