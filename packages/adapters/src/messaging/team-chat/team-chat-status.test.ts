import { deferred } from "@rakazo/core/test-async";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createWorkingStatus,
  toolWorkingStatus,
  WORKING_STATUS_REFRESH_MS,
  WORKING_STATUS_THROTTLE_MS,
} from "./team-chat-status.js";

describe("createWorkingStatus", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows only the latest of a burst, and again before the chat app drops it", async () => {
    const write = vi.fn(async (_status: string) => true);
    const status = createWorkingStatus(write);
    for (const step of ["one", "two", "three"]) status.show(step);
    await vi.advanceTimersByTimeAsync(WORKING_STATUS_THROTTLE_MS - 1);
    expect(write.mock.calls).toEqual([["one"]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(write.mock.calls).toEqual([["one"], ["three"]]);
    await vi.advanceTimersByTimeAsync(WORKING_STATUS_REFRESH_MS);
    expect(write.mock.calls).toEqual([["one"], ["three"], ["three"]]);
  });

  it("clears after a write still on its way, and shows nothing more", async () => {
    const slow = deferred<boolean>();
    const write = vi.fn(async (_status: string) => true).mockReturnValueOnce(slow.promise);
    const status = createWorkingStatus(write);
    status.show("one");
    status.show("two");
    const cleared = status.clear();
    expect(write.mock.calls).toEqual([["one"]]);
    slow.resolve(true);
    await cleared;
    status.show("three");
    await vi.advanceTimersByTimeAsync(WORKING_STATUS_REFRESH_MS);
    expect(write.mock.calls).toEqual([["one"], [""]]);
  });

  it.each([
    ["a refusal", async () => false, [["one"]]],
    [
      "a failure, clearing it in case it landed",
      () => Promise.reject(new Error("timed out")),
      [["one"], [""]],
    ],
  ])("stops at %s", async (_label, answer, sent) => {
    const write = vi.fn((_status: string): Promise<boolean> => answer());
    const status = createWorkingStatus(write);
    status.show("one");
    await vi.advanceTimersByTimeAsync(0);
    status.show("two");
    await vi.advanceTimersByTimeAsync(WORKING_STATUS_REFRESH_MS);
    await status.clear();
    expect(write.mock.calls).toEqual(sent);
  });
});

it("never shows a tool's id", () => {
  expect(toolWorkingStatus("acme_payroll", true)).toBe("is using a connected app");
  expect(toolWorkingStatus("list_secrets", false)).toBe("is working on it");
});
