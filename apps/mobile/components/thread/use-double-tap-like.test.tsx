// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useDoubleTapLike } from "./use-double-tap-like";

vi.mock("../../lib/native/haptics", () => ({ hapticImpact: vi.fn() }));

it("clears the optimistic like when the reaction is rejected so a later tap can retry", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const like = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(true);
  let current!: ReturnType<typeof useDoubleTapLike>;
  function Probe() {
    current = useDoubleTapLike(false, like);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await act(async () => current.likeOnce());
  expect(current.optimisticLike).toBe(false);
  await act(async () => current.likeOnce());
  expect(like).toHaveBeenCalledTimes(2);
  expect(current.optimisticLike).toBe(true);
  await act(async () => root.unmount());
});

it("keeps likeOnce stable across renders and calls the latest like", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const first = vi.fn().mockResolvedValue(true);
  const second = vi.fn().mockResolvedValue(true);
  let current!: ReturnType<typeof useDoubleTapLike>;
  function Probe({ like }: { like: () => Promise<boolean> }) {
    current = useDoubleTapLike(false, like);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe like={first} />));
  const likeOnce = current.likeOnce;
  await act(async () => root.render(<Probe like={second} />));
  expect(current.likeOnce).toBe(likeOnce);
  await act(async () => likeOnce());
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});
