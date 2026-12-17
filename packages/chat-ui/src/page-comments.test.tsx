// @vitest-environment jsdom
import type { PageCommentDraft, PageEditEvent } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PageComments } from "./page-comments";
import { usePageComments } from "./page-comments";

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
const sent: PageCommentDraft[][] = [];

function Probe({ events }: { events: PageEditEvent[] }) {
  comments = usePageComments({
    page: { id: "p1", version: 3 },
    store,
    onChanged,
    send: async (batch, _version, _signal, emit) => {
      sent.push(batch);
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

it("does not reread persisted comments as picks and positions change", () => {
  const read = vi.spyOn(store, "read");
  try {
    act(() => root.render(<Probe events={[]} />));
    act(() => comments.frame.onPick(pick));
    act(() => comments.frame.onRects({ pick: pick.rect }));
    expect(read).toHaveBeenCalledOnce();
  } finally {
    read.mockRestore();
  }
});

it("clears the queue, leaves comment mode and reads the page again when the bot changed it", async () => {
  act(() => root.render(<Probe events={[]} />));
  act(() => comments.setOn(true));
  await queueAndSend([{ kind: "edited", version: 4 }]);
  expect(comments.comments).toEqual([]);
  expect(kept).toEqual([]);
  expect(comments.on).toBe(false);
  expect(onChanged).toHaveBeenCalledOnce();
});

it("finishes a comment the bot only answered in the chat, without touching the page", async () => {
  await queueAndSend([{ kind: "unchanged" }]);
  expect(comments.comments).toEqual([]);
  expect(onChanged).not.toHaveBeenCalled();
});

it("drops a comment whose block is gone and sends the rest, never retargeted", async () => {
  act(() => root.render(<Probe events={[]} />));
  for (const note of ["One", "Two"]) {
    act(() => comments.frame.onPick(pick));
    act(() => void comments.add(note));
  }
  const [gone] = comments.comments;
  act(() => root.render(<Probe events={[{ kind: "lost", ids: [gone!.id] }]} />));
  await act(async () => comments.send());
  expect(sent.at(-1)).toHaveLength(2);
  expect(kept.map((comment) => comment.note)).toEqual(["Two"]);
});

it("leaves a stale or failed send queued, and keeps what was queued while the bot worked", async () => {
  act(() => root.render(<Probe events={[{ kind: "failed", message: "x" }]} />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("First"));
  const [first] = comments.comments;
  await act(async () => {
    comments.send();
    kept = [...kept, { ...first!, id: "later", note: "Second" }];
  });
  expect(kept.map((comment) => comment.id)).toEqual([first!.id, "later"]);
  expect(comments.sending).toEqual([]);
});

it("keeps the pick when the queue is full, so the note is not lost", () => {
  kept = Array.from({ length: 64 }, (_, index) => ({
    id: `c${index}`,
    anchor: { ...pick.anchor, version: 3 },
    label: "x",
    note: "n",
  }));
  act(() => root.render(<Probe events={[]} />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("One more"));
  expect(comments.comments).toHaveLength(64);
  expect(comments.pick).not.toBeNull();
});
