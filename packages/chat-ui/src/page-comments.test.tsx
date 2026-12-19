// @vitest-environment jsdom
import type { PageCommentDraft, PageEditEvent } from "@rakazo/contracts";
import { validPageComments } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PageComments } from "./page-comments";
import { usePageComments } from "./page-comments";

const pick = {
  anchor: { start: 10, end: 40, hash: "ab12cd34", component: "Chart", occurrence: 0 },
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
const onFailed = vi.fn();
const sent: PageCommentDraft[][] = [];
const nonces: string[] = [];

function Probe({ events, lose }: { events: PageEditEvent[]; lose?: boolean }) {
  comments = usePageComments({
    page: { id: "p1", version: 3 },
    store,
    onChanged,
    onFailed,
    send: async (batch, _version, nonce, _signal, emit) => {
      sent.push(batch);
      nonces.push(nonce);
      for (const event of events) emit(event);
      if (lose) throw new Error("connection lost");
    },
  });
  return null;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
  kept = [];
  onChanged.mockClear();
  onFailed.mockClear();
  nonces.length = 0;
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

it("adds to what another tab queued meanwhile instead of replacing it", () => {
  act(() => root.render(<Probe events={[]} />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("First"));
  kept = [...kept, { ...kept[0]!, id: "other-tab", note: "Elsewhere" }];
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("Second"));
  expect(kept.map((comment) => comment.note)).toEqual(["First", "Elsewhere", "Second"]);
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

it("keeps the draft when another tab takes the last slot before the write", () => {
  act(() => root.render(<Probe events={[]} />));
  act(() => comments.frame.onPick(pick));
  kept = Array.from({ length: 64 }, (_, index) => ({
    id: `other-${index}`,
    anchor: { ...pick.anchor, version: 3 },
    label: "Chart",
    note: "n",
  }));
  act(() => void comments.add("Still typing"));
  expect(kept).toHaveLength(64);
  expect(comments.full).toBe(true);
  expect(comments.pick).toEqual(pick);
});

it("distinguishes a pending turn from a failed one", async () => {
  await queueAndSend([{ kind: "failed", message: "waiting", stillWorking: true }]);
  expect(onFailed).toHaveBeenCalledWith(true);
  expect(kept).toHaveLength(1);
});

it("rejoins a disconnected batch after reopening, without consuming later notes", async () => {
  act(() => root.render(<Probe events={[]} lose />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("First"));
  await act(async () => comments.send());
  act(() => root.unmount());
  kept = validPageComments(JSON.parse(JSON.stringify(kept)));
  root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe events={[{ kind: "unchanged" }]} />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("Later"));
  await act(async () => comments.send());
  expect(nonces[1]).toBe(nonces[0]);
  expect(sent.at(-1)?.[0]).not.toHaveProperty("attempt");
  expect(sent.at(-1)?.map((c) => c.note)).toEqual(["First"]);
  expect(kept.map((c) => c.note)).toEqual(["Later"]);
});

it("keeps a note still being written when the owner sends the queued ones", async () => {
  act(() => root.render(<Probe events={[{ kind: "edited", version: 4 }]} />));
  act(() => comments.setOn(true));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("First"));
  const next = { ...pick, label: "Another chart" };
  act(() => comments.frame.onPick(next));
  await act(async () => comments.send());
  expect(comments.pick).toEqual(next);
  expect(comments.on).toBe(true);
  expect(kept).toHaveLength(0);
});

it("uses one request identity when two tabs send the same queue", async () => {
  const second = createRoot(document.createElement("div"));
  try {
    act(() => root.render(<Probe events={[]} lose />));
    act(() => comments.frame.onPick(pick));
    act(() => void comments.add("First"));
    const first = comments;
    act(() => second.render(<Probe events={[]} lose />));
    const other = comments;
    await act(async () => {
      await Promise.all([first.send(), other.send()]);
    });
    expect(nonces).toEqual([nonces[0], nonces[0]]);
  } finally {
    act(() => second.unmount());
  }
});

it("sends again under the same nonce after a lost response, and under a new one after a failed turn", async () => {
  act(() => root.render(<Probe events={[]} lose />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("First"));
  await act(async () => comments.send());
  await act(async () => comments.send());
  expect(nonces[1]).toBe(nonces[0]);
  expect(onFailed).toHaveBeenCalledTimes(2);

  // The server says the turn is over for good: a retry is a new request.
  act(() => root.render(<Probe events={[{ kind: "failed", message: "x" }]} />));
  await act(async () => comments.send());
  await act(async () => comments.send());
  expect(nonces[3]).not.toBe(nonces[2]);
  // A turn still going is joined again.
  act(() => root.render(<Probe events={[{ kind: "failed", message: "x", stillWorking: true }]} />));
  await act(async () => comments.send());
  await act(async () => comments.send());
  expect(nonces[5]).toBe(nonces[4]);
});
