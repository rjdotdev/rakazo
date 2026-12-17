// @vitest-environment jsdom
import type { PageCommentDraft, PageEditEvent } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PageComments } from "./page-comments";
import { usePageComments } from "./page-comments";

const words = {
  lost: "lost",
  gone: "gone",
  stale: "stale",
  unchanged: "unchanged",
  failed: "failed",
  noAnswer: "no answer",
  sendFailed: "send failed",
};
const pick = {
  anchor: { start: 10, end: 40, hash: "h", component: "Chart", occurrence: 0 },
  label: "Chart",
  rect: { x: 0, y: 0, width: 10, height: 10 },
};

let root: Root;
let comments: PageComments;
let kept: PageCommentDraft[] = [];
const store = {
  read: () => kept,
  write: (_: string, next: readonly PageCommentDraft[]) => {
    kept = [...next];
  },
};
const onChanged = vi.fn();

function Probe({ events }: { events: PageEditEvent[] }) {
  comments = usePageComments({
    page: { id: "p1", version: 3 },
    store,
    words,
    onChanged,
    send: async (_batch, _version, _signal, emit) => {
      for (const event of events) emit(event);
    },
  });
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  kept = [];
  onChanged.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

async function queueAndSend(events: PageEditEvent[]) {
  act(() => root.render(<Probe events={events} />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("Make it daily"));
  await act(async () => comments.send());
}

it("clears the queue and reads the page again when the bot changed it", async () => {
  await queueAndSend([{ kind: "edited", version: 4, text: "Made the chart daily." }]);
  expect(comments.comments).toEqual([]);
  expect(kept).toEqual([]);
  expect(comments.applied).toBe("Made the chart daily.");
  expect(onChanged).toHaveBeenCalledOnce();
});

it("keeps a comment the bot answered without changing, with its reply", async () => {
  await queueAndSend([{ kind: "unchanged", text: "That is already daily." }]);
  const [comment] = comments.comments;
  expect(kept).toHaveLength(1);
  expect(comments.problemOf(comment!.id)).toEqual({
    reason: "unchanged",
    reply: "That is already daily.",
  });
  expect(onChanged).not.toHaveBeenCalled();
});

it("keeps what was queued while the bot worked, and what it could not find", async () => {
  act(() => root.render(<Probe events={[]} />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("First"));
  const [first] = comments.comments;
  await act(async () => {
    comments.send();
    kept = [...kept, { ...first!, id: "later", note: "Second" }];
  });
  expect(kept.map((comment) => comment.id)).toContain("later");
  expect(comments.problemOf(first!.id)).toEqual({ reason: "no answer" });
});
