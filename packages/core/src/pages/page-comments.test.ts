import { expect, it } from "vitest";
import type { PageCitation } from "./page-citations.js";
import { citationKey, pageCitationText, pagePickKey } from "./page-citations.js";
import {
  followPageComments,
  pageComment,
  pageCommentPick,
  pageCommentPlaces,
  pageCommentsMessage,
  pageEditInput,
  pageEditProgress,
  pageScrollTop,
  withPageComment,
} from "./page-comments.js";
import { changedPageMarks } from "./page-spots.js";

const mark = (start: number, end: number, hash: string, name = "Text") => ({
  start,
  end,
  hash,
  name,
});
const MARKS = [
  mark(0, 100, "aaaaaaaa", "Page"),
  mark(10, 30, "bbbbbbbb"),
  mark(40, 60, "cccccccc"),
];
const spot = { start: 10, end: 30, hash: "bbbbbbbb", text: "Ship on Friday" };
const rect = { x: 1, y: 2, width: 30, height: 40 };
const message = { type: "rakazo-page:comment-pick", spot, rect };
const page = { id: "p1", title: "Plan" };
const comment = (over: Partial<PageCitation> = {}): PageCitation => ({
  page,
  anchor: { section: "Plan" },
  text: spot.text,
  comment: "Make it Thursday",
  pick: { spot },
  ...over,
});

it("takes a pick only for a block the shown page has", () => {
  expect(pageCommentPick({ ...message, path: [0, 2], words: true }, MARKS)).toEqual({
    pick: { spot, path: [0, 2], words: true },
    rect,
  });
  for (const forged of [
    { ...message, type: "rakazo-page:comment" },
    { ...message, spot: { ...spot, start: 11 } },
    { ...message, spot: { ...spot, note: "<b>" } },
    { ...message, spot: { ...spot, text: "x".repeat(201) } },
    { ...message, rect: { ...rect, width: Number.POSITIVE_INFINITY } },
    { ...message, rect: { ...rect, height: -1 } },
    { ...message, path: ["0"] },
    { ...message, words: "Friday" },
    { ...message, words: true, spot: { ...spot, text: " " } },
    null,
  ])
    expect(pageCommentPick(forged, MARKS)).toBeNull();
});

it("reads at most one place more than there can be comments, and never a bad box", () => {
  const places = Array.from({ length: 80 }, (_, index) => ({ id: String(index), rect }));
  places[1] = { id: "1", rect: { ...rect, x: Number.NaN } };
  const found = pageCommentPlaces({ type: "rakazo-page:comment-places", places })!;
  expect(found.size).toBe(65);
  expect(found.get("0")).toEqual(rect);
  expect(found.get("1")).toBeNull();
  expect(pageScrollTop({ type: "rakazo-page:scroll", top: 12 })).toBe(12);
  expect(pageScrollTop({ type: "rakazo-page:scroll", top: -1 })).toBeNull();
});

it("tells the page which places have comments and never what they say", () => {
  const picks = [{ spot, words: true as const }];
  const told = pageCommentsMessage(true, picks);
  expect(told.items).toEqual([
    { id: pagePickKey(picks[0]!), start: 10, end: 30, hash: "bbbbbbbb", words: "Ship on Friday" },
  ]);
  expect(JSON.stringify(told)).not.toContain("Thursday");
});

it("moves a comment with its block, and marks one lost instead of moving it elsewhere", () => {
  const waiting = [comment(), { ...comment(), pick: undefined, text: "Cited" }];
  expect(followPageComments(waiting, { id: "p1", marks: MARKS })).toBe(waiting);
  expect(followPageComments(waiting, { id: "p2", marks: [] })).toBe(waiting);

  const moved = followPageComments(waiting, { id: "p1", marks: [mark(15, 35, "bbbbbbbb")] });
  expect(moved[0]).toMatchObject({ pick: { spot: { start: 15, end: 35 } }, lost: undefined });
  const twice = [mark(0, 20, "bbbbbbbb"), mark(50, 70, "bbbbbbbb")];
  const lost = followPageComments(waiting, { id: "p1", marks: twice });
  expect(lost[0]).toMatchObject({ lost: true, comment: "Make it Thursday" });
  expect(lost[1]).toBe(waiting[1]);
  expect(followPageComments(lost, { id: "p1", marks: MARKS })[0]!.lost).toBeUndefined();
});

it("sends the places apart from the text, which quotes each and names the page once needed", () => {
  const waiting = [comment(), { ...comment(), pick: undefined, text: "Cited" }];
  expect(pageEditInput(waiting)).toEqual({ pageId: "p1", spots: [spot] });
  expect(pageEditInput([waiting[1]!])).toBeUndefined();
  expect(pageCitationText([waiting[0]!], "p1")).toBe("> Ship on Friday\n\nMake it Thursday");
  expect(pageCitationText([waiting[0]!])).toContain("> [Plan](page:p1)\n> Ship on Friday");
  expect(citationKey(waiting[0]!)).not.toBe(citationKey(waiting[1]!));
});

it("outlines the commented block as a whole and other new blocks by their innermost part", () => {
  const before = [
    mark(0, 100, "00000001", "Page"),
    mark(10, 40, "00000002", "Section"),
    mark(15, 30, "00000003"),
    mark(50, 80, "00000004", "Section"),
    mark(55, 70, "00000005"),
  ];
  const after = [
    mark(0, 104, "10000001", "Page"),
    mark(10, 42, "10000002", "Section"),
    mark(15, 32, "10000003"),
    mark(52, 84, "10000004", "Section"),
    mark(57, 74, "10000005"),
  ];
  const starts = (commented: { start: number; end: number }[]) =>
    changedPageMarks(before, after, commented).map(({ start }) => start);
  expect(starts([before[1]!])).toEqual([10, 57]);
  expect(starts([])).toEqual([15, 57]);
  expect(changedPageMarks(before, before)).toEqual([]);
});

it("outlines no untouched block when a commented one is removed, or one is added above it", () => {
  const before = [mark(0, 90, "00000001", "Page"), ...["a", "b", "c"].map(card)];
  function card(letter: string, index: number) {
    return mark(10 + index * 20, 20 + index * 20, letter.repeat(8));
  }
  const page = (...letters: string[]) => [mark(0, 95, "10000001", "Page"), ...letters.map(card)];
  const starts = (after: string[]) =>
    changedPageMarks(before, page(...after), [before[2]!]).map(({ start }) => start);
  expect(starts(["a", "c"])).toEqual([]);
  expect(starts(["d", "a", "e", "c"])).toEqual([50, 10]);
  // In two parts now, both of them are what the comment asked for.
  expect(starts(["a", "d", "e", "c"])).toEqual([30, 50]);
});

it("keeps one message to one page and at most 64 comments, replacing the one it edits", () => {
  const at = (start: number, on = page) =>
    pageComment(on, { spot: { ...spot, start, end: start + 5 } }, ` note ${start} `);
  const cited = comment({ pick: undefined, text: "Cited" });
  const first = at(0);
  expect(first.comment).toBe("note 0");
  expect(withPageComment([first, cited], at(200), first)).toEqual({
    citations: [at(200), cited],
  });
  const full = Array.from({ length: 64 }, (_, index) => at(index));
  expect(withPageComment([...full, cited], at(100))).toEqual({ full: true });
  expect(withPageComment(full, { ...at(3), comment: "new" })).toMatchObject({
    citations: { 3: { comment: "new" }, length: 64 },
  });
  expect(withPageComment([first], at(0, { id: "p2", title: "Budget" }))).toEqual({
    otherPage: "Plan",
  });
});

it("follows the turn the newest comments started, to its reply", () => {
  const asked = {
    role: "user",
    runId: "run-1" as string | undefined,
    blocks: [{ kind: "page_edit" as const, pageId: "p1", version: 1, spots: [spot] }],
  };
  const said = (text: string, runId = "run-1") => ({
    role: "bot",
    runId,
    blocks: [{ kind: "text" as const, text }],
  });
  const later = { role: "user", runId: "run-2", blocks: [{ kind: "text" as const, text: "Hi" }] };
  const run = { id: "run-1", botId: "bot-1" };
  expect(pageEditProgress([asked], [run], "p1")).toEqual({ state: "working", run });
  expect(pageEditProgress([asked], [run], "p2")).toBeNull();
  expect(pageEditProgress([asked, said("Done.")], [], "p1")).toEqual({
    state: "replied",
    reply: said("Done."),
  });
  // Stopped or failed: nothing was said, and the chat shows why.
  expect(pageEditProgress([asked], [], "p1")).toEqual({ state: "silent" });
  expect(pageEditProgress([asked, said("Done."), later], [], "p1")).toBeNull();
  // The person answered a question of that turn, which then went on.
  const question = {
    role: "bot",
    runId: "run-1",
    blocks: [{ kind: "ask" as const, text: "Which?", status: "answered" as const }],
  };
  const answer = { ...later, runId: "run-1" };
  expect(pageEditProgress([asked, question, answer, said("Done.")], [], "p1")).toEqual({
    state: "replied",
    reply: said("Done."),
  });
  // Waiting behind another turn, the message does not name its own.
  const at = (minute: number) => ({ createdAt: new Date(minute * 60_000).toISOString() });
  const waiting = { ...asked, runId: undefined, ...at(5) };
  const busy = { ...run, id: "run-0", ...at(1) };
  expect(pageEditProgress([waiting, later], [busy], "p1")).toEqual({ state: "queued", run: busy });
  expect(pageEditProgress([waiting], [{ ...run, ...at(6) }], "p1")).toMatchObject({
    state: "working",
  });
  expect(pageEditProgress([waiting], [{ ...run, id: "run-0" }], "p1")).toMatchObject({
    run: { id: "run-0" },
  });
  expect(pageEditProgress([waiting, later], [{ ...run, id: "run-2" }], "p1")).toBeNull();
  expect(pageEditProgress([waiting, question, answer, said("Done.")], [], "p1")).toEqual({
    state: "replied",
    reply: said("Done."),
  });
});
