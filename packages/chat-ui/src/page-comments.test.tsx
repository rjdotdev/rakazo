// @vitest-environment jsdom
import type { PageCommentDraft, PageEditEvent } from "@rakazo/contracts";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PageComments } from "./page-comments";
import { usePageComments } from "./page-comments";

const words = { stale: "stale", couldNot: "could not", sendFailed: "send failed" };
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
    words,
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

it("clears the queue, leaves comment mode and reads the page again when the bot changed it", async () => {
  act(() => root.render(<Probe events={[]} />));
  act(() => comments.setOn(true));
  await queueAndSend([{ kind: "edited", version: 4, text: "Made the chart daily.", outcomes: [] }]);
  expect(comments.comments).toEqual([]);
  expect(kept).toEqual([]);
  expect(comments.applied).toBe(1);
  expect(comments.on).toBe(false);
  expect(onChanged).toHaveBeenCalledOnce();
});

it("takes each comment's own outcome: a change, an answer with its reply, one it could not do", async () => {
  act(() => root.render(<Probe events={[]} />));
  const ids: string[] = [];
  for (const note of ["One", "Two", "Three"]) {
    act(() => comments.frame.onPick(pick));
    act(() => void comments.add(note));
  }
  for (const comment of comments.comments) ids.push(comment.id);
  act(() =>
    root.render(
      <Probe
        events={[
          {
            kind: "edited",
            version: 4,
            text: "",
            outcomes: [
              { id: ids[0]!, outcome: "changed", text: "" },
              { id: ids[1]!, outcome: "answered", text: "It is already daily." },
              { id: ids[2]!, outcome: "could-not", text: "" },
            ],
          },
        ]}
      />,
    ),
  );
  await act(async () => comments.send());
  expect(kept.map((comment) => comment.id)).toEqual([ids[2]]);
  expect(comments.answers.map((answer) => [answer.comment.id, answer.reply])).toEqual([
    [ids[1], "It is already daily."],
  ]);
  expect(comments.problemOf(ids[2]!)).toEqual({ reason: "could not" });
  expect(comments.applied).toBe(1);
});

it("takes a turn that only answered as an answer, and Make the change asks again", async () => {
  await queueAndSend([{ kind: "unchanged", text: "That is already daily.", outcomes: [] }]);
  expect(comments.comments).toEqual([]);
  expect(comments.answers).toHaveLength(1);
  expect(comments.answers[0]!.reply).toBe("That is already daily.");
  expect(onChanged).not.toHaveBeenCalled();
  await act(async () => comments.makeChange(comments.answers[0]!));
  expect(sent.at(-1)).toMatchObject([{ note: "Make it daily", again: true }]);
});

it("sends a comment whose spot was removed as a note about the whole page", async () => {
  await queueAndSend([{ kind: "lost", ids: [] }]);
  const [comment] = comments.comments;
  act(() => comments.frame.onRects({ [comment!.id]: null }));
  expect(comments.removed(comment!)).toBe(true);
  await act(async () => comments.sendForPage(comment!.id));
  expect(kept[0]!.anchor).toBeNull();
});

it("sends words typed in the composer as one more note about the page", async () => {
  act(() => root.render(<Probe events={[]} />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("First"));
  await act(async () => comments.send("and tidy the footer"));
  expect(kept.map((comment) => [comment.note, comment.anchor === null])).toEqual([
    ["First", false],
    ["and tidy the footer", true],
  ]);
});

it("keeps what was queued while the bot worked, and says so for one that got no answer", async () => {
  act(() => root.render(<Probe events={[]} />));
  act(() => comments.frame.onPick(pick));
  act(() => void comments.add("First"));
  const [first] = comments.comments;
  await act(async () => {
    comments.send();
    kept = [...kept, { ...first!, id: "later", note: "Second" }];
  });
  expect(kept.map((comment) => comment.id)).toContain("later");
  expect(comments.problemOf(first!.id)).toEqual({ reason: "could not" });
});
