import { describe, expect, it } from "vitest";
import {
  firstReplyRow,
  replyStartScrollTop,
  transcriptCanSnapAfterFrame,
  transcriptIsNearEnd,
  transcriptMovedDown,
} from "./transcript-scroll.js";

describe("transcriptIsNearEnd", () => {
  it("follows only while the viewport is within 80px of the latest message", () => {
    expect(transcriptIsNearEnd({ scrollHeight: 1_000, scrollTop: 421, clientHeight: 500 })).toBe(
      true,
    );
    expect(transcriptIsNearEnd({ scrollHeight: 1_000, scrollTop: 420, clientHeight: 500 })).toBe(
      false,
    );
  });
});

describe("transcriptCanSnapAfterFrame", () => {
  it("does not snap after the reader moves while the frame is queued", () => {
    const transcript = { scrollTop: 950 };
    expect(transcriptCanSnapAfterFrame(transcript, transcript, 950)).toBe(true);
    transcript.scrollTop = 920;
    expect(transcriptCanSnapAfterFrame(transcript, transcript, 950)).toBe(false);
  });

  it("does not snap a replacement transcript", () => {
    const queuedTranscript = { scrollTop: 950 };
    const replacementTranscript = { scrollTop: 950 };
    expect(transcriptCanSnapAfterFrame(replacementTranscript, queuedTranscript, 950)).toBe(false);
  });
});

describe("transcriptMovedDown", () => {
  it("does not treat an uninitialized baseline as downward movement", () => {
    expect(transcriptMovedDown(null, 920)).toBe(false);
    expect(transcriptMovedDown(950, 920)).toBe(false);
    expect(transcriptMovedDown(920, 950)).toBe(true);
  });
});

describe("replyStartScrollTop", () => {
  const view = (scrollHeight: number) => ({
    scrollHeight,
    scrollTop: 300,
    clientHeight: 500,
    getBoundingClientRect: () => ({ top: 100 }) as DOMRect,
  });
  const row = { getBoundingClientRect: () => ({ top: 400 }) as DOMRect };

  it("keeps following while the reply's first line would stay in view at the end", () => {
    expect(replyStartScrollTop(view(1_036), row, 64)).toBeNull();
  });

  it("stops with the reply's first line under the top padding once it would scroll away", () => {
    expect(replyStartScrollTop(view(1_037), row, 64)).toBe(536);
  });
});

describe("firstReplyRow", () => {
  it("skips hidden stacked approval rows and anchors on the visible card", () => {
    const visible = { hidden: false, closest: () => null };
    const hidden = { hidden: true, closest: () => hidden };
    const element = {
      querySelector: (selector: string) =>
        selector.includes("m1") ? hidden : selector.includes("m2") ? visible : null,
    } as unknown as HTMLElement;
    const origCss = globalThis.CSS;
    globalThis.CSS = { escape: (value: string) => value } as typeof CSS;
    try {
      const messages = [
        { id: "u1", role: "user" },
        { id: "m1", role: "bot" },
        { id: "m2", role: "bot" },
      ];
      expect(firstReplyRow(element, messages, new Set(["u1"]))).toBe(visible);
    } finally {
      globalThis.CSS = origCss;
    }
  });
});
