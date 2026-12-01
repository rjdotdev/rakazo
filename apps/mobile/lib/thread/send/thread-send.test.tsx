// @vitest-environment jsdom
import type { MessageBlock } from "@rakazo/contracts";
import { REPLY_QUOTE_COMMENT_MAX_LENGTH, THREAD_MESSAGE_TEXT_MAX_LENGTH } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Alert } from "react-native";
import { expect, it, vi } from "vitest";
import { rpc } from "../../api/api";
import { hapticImpact, hapticSuccess } from "../../native/haptics";
import { startWorkActivity } from "../../notifications/work-activity";
import * as feedbackModule from "./thread-feedback";

const navigation = vi.hoisted(() => ({
  focused: true,
  isFocused() {
    return this.focused;
  },
}));

vi.mock("react-native", () => ({ Alert: { alert: vi.fn() } }));
vi.mock("../../native/haptics", () => ({ hapticImpact: vi.fn(), hapticSuccess: vi.fn() }));
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useNavigation: () => navigation,
}));
vi.mock("../../api/api", () => ({
  currentApiBase: () => "https://app.example",
  rpc: vi.fn(),
  selectedSpaceId: () => null,
}));
vi.mock("../../notifications/live-notifications", () => ({
  resumeLiveNotifications: async () => undefined,
}));
vi.mock("../../notifications/focus-prompt", () => ({ cancelFocusPrompt: () => undefined }));
vi.mock("./unsent-sends", () => ({ prepareUnsentSends: async () => undefined }));
vi.mock("../../api/session", () => ({
  loadSessionToken: async () => "token",

  currentSessionGeneration: () => 1,
  registerSessionDiskCache: () => undefined,
}));
vi.mock("../../pages/page-runtime", () => ({ loadPageRuntime: async () => "" }));
vi.mock("../../notifications/work-activity", () => ({ startWorkActivity: vi.fn() }));

const { useThreadSend } = await import("./thread-send");
const { deliverSend } = feedbackModule;
const { offerPageReply } = await import("../../pages/pages");

type Sender = ReturnType<typeof useThreadSend>;
const card = (id: string, pageId: string): { id: string; role: "bot"; blocks: MessageBlock[] } => ({
  id,
  role: "bot",
  blocks: [{ kind: "page", pageId, version: 1, title: `Page ${pageId}` }],
});
const said = (id: string, text: string) => ({
  id,
  role: "user" as const,
  blocks: [{ kind: "text" as const, text }],
});

/** The chat's sender with `messages` loaded, a composer holding what replies add to it. */
async function chat(messages: object[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const payloads: unknown[] = [];
  let sender!: Sender;
  let draft = "";
  const feedback = {
    setError: () => undefined,
    sendAttempt: (payload: unknown) => {
      payloads.push(payload);
      return { payload, clientNonce: "n1", artifactIds: new Map(), state: "queued" };
    },
    send: async () => undefined,
  };
  function Harness() {
    sender = useThreadSend({
      botId: "bot-1",
      readOnly: false,
      threadKey: "bot-1",
      history: {
        snapRef: { current: { messages } },
        pinnedAroundRef: { current: null },
        jumpScrollTarget: { current: null },
      },
      scroll: { follow: () => undefined, behavior: { current: { onOwnSend: () => undefined } } },
      feedback,
      attachments: {
        pendingAttachments: [],
        setPendingAttachments: () => undefined,
        setAttachmentNotice: () => undefined,
        importingShare: { current: false },
      },
      mentionBotsRef: { current: [] },
      activeBotId: { current: "bot-1" },
      activeGroupId: { current: undefined },
      isCurrentTarget: () => true,
      refresh: async () => undefined,
      showLatest: () => undefined,
      markCaughtUp: () => undefined,
      openBotChat: () => undefined,
    } as never);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
  sender.composerRef.current = {
    snapshot: () => ({
      promptText: draft,
      mentions: [],
      skill: null,
      replyTargetId: sender.replyTarget?.id,
      replyQuote: sender.replyQuote,
      replyQuoteComment: sender.replyQuoteComment,
      attachmentIds: [],
    }),
    addReply: (text: string) => {
      draft = draft ? `${draft} ${text}` : text;
    },
    reset: () => {
      draft = "";
    },
  } as never;
  const sent = async (): Promise<Record<string, unknown> | undefined> => {
    payloads.length = 0;
    await act(async () => sender.send());
    const request = vi.fn(async () => ({ seq: 1 }));
    const payload = payloads.at(-1) as Parameters<typeof deliverSend>[0] | undefined;
    if (!payload) return undefined;
    const attempt = { clientNonce: "n1", artifactIds: new Map() };
    await deliverSend(payload, attempt as never, request as never);
    return (request.mock.calls.at(-1) as unknown[] | undefined)?.[1] as never;
  };
  return {
    sender: () => sender,
    root,
    sent,
    tapOnPage: (pageId: string, title: string, text: string) =>
      act(async () => {
        offerPageReply("bot-1", { text, page: { id: pageId, title } });
        sender.receivePageReply();
      }),
  };
}

it("taps only valid sends and confirms delivery only for the visible chat", async () => {
  let delivered!: Parameters<typeof feedbackModule.subscribeDelivered>[0];
  const subscription = vi
    .spyOn(feedbackModule, "subscribeDelivered")
    .mockImplementation((listener) => {
      delivered = listener;
      return () => {};
    });
  const view = await chat([]);
  vi.mocked(hapticImpact).mockClear();
  vi.mocked(hapticSuccess).mockClear();
  try {
    await act(async () => view.sender().send());
    expect(hapticImpact).not.toHaveBeenCalled();
    view.sender().composerRef.current?.addReply("Hello");
    await act(async () => view.sender().send());
    expect(hapticImpact).toHaveBeenCalledTimes(1);
    expect(hapticSuccess).not.toHaveBeenCalled();
    const attempt = {
      payload: {
        originThreadKey: "bot-1",
        initialBotTarget: "bot-1",
        botTarget: "bot-1",
        plan: {},
      },
    } as Parameters<typeof delivered>[0];
    delivered(attempt);
    expect(hapticSuccess).toHaveBeenCalledTimes(1);
    navigation.focused = false;
    delivered(attempt);
    navigation.focused = true;
    delivered({ ...attempt, payload: { ...attempt.payload, originThreadKey: "bot-2" } });
    expect(hapticSuccess).toHaveBeenCalledTimes(1);
  } finally {
    navigation.focused = true;
    await act(async () => view.root.unmount());
    subscription.mockRestore();
  }
});

it("shows the bots at work outside the app once the server accepts a run", async () => {
  let delivered!: Parameters<typeof feedbackModule.subscribeDelivered>[0];
  const subscription = vi
    .spyOn(feedbackModule, "subscribeDelivered")
    .mockImplementation((listener) => {
      delivered = listener;
      return () => {};
    });
  const view = await chat([]);
  vi.mocked(startWorkActivity).mockClear();
  try {
    const payload = { originThreadKey: "bot-1", botTarget: "bot-1", plan: {} };
    delivered({ payload, spaceId: "space-1" } as never);
    expect(startWorkActivity).not.toHaveBeenCalled();
    // From a chat the user has left, too: the card is for when they are elsewhere.
    navigation.focused = false;
    delivered({
      payload,
      spaceId: "space-1",
      acceptedRun: { runId: "run-1", taskId: "task-1" },
    } as never);
    expect(startWorkActivity).toHaveBeenCalledWith({
      title: "",
      spaceId: "space-1",
      target: { botId: "bot-1" },
    });
  } finally {
    navigation.focused = true;
    await act(async () => view.root.unmount());
    subscription.mockRestore();
  }
});

it("does not confirm a card answer accepted after navigation leaves the mounted chat", async () => {
  const accept = deferred();
  vi.mocked(rpc).mockReturnValueOnce(accept.promise as never);
  const view = await chat([]);
  vi.mocked(hapticSuccess).mockClear();
  try {
    const saving = view.sender().answer({ id: "ask-1", runId: "run-1" } as never, "yes");
    navigation.focused = false;
    accept.resolve();
    await saving;
    expect(hapticSuccess).not.toHaveBeenCalled();
    navigation.focused = true;
    await view.sender().answer({ id: "ask-2", runId: "run-1" } as never, "yes");
    expect(hapticSuccess).toHaveBeenCalledOnce();
  } finally {
    navigation.focused = true;
    await act(async () => view.root.unmount());
  }
});

it("sends a page's reply about that page: its card here, else a link, over an earlier pick", async () => {
  // Two pages in the chat; the older one's reply answers its own card, not the newest page.
  const twoPages = await chat([card("m1", "p-old"), card("m2", "p-new"), said("m3", "hi")]);
  await twoPages.tapOnPage("p-old", "Old plan", "Use option B");
  expect(await twoPages.sent()).toMatchObject({
    botId: "bot-1",
    text: "Use option B",
    replyToMessageId: "m1",
    fromPage: true,
    replyQuote: undefined,
  });

  // A message picked to reply to before the page opened gives way to the page.
  await act(async () => twoPages.sender().setReplyTarget(said("m3", "hi") as never));
  await twoPages.tapOnPage("p-new", "New plan", "Ship it");
  expect(await twoPages.sent()).toMatchObject({ replyToMessageId: "m2", fromPage: true });
  await act(async () => twoPages.root.unmount());

  // The page's card isn't loaded here: the message names the page instead.
  const noCard = await chat([said("m3", "hi")]);
  await act(async () => noCard.sender().setReplyTarget(said("m3", "hi") as never));
  await noCard.tapOnPage("p-old", "Q3 [draft]", "Use option B");
  const linked = await noCard.sent();
  expect(linked).toMatchObject({ text: "[Q3 \\[draft\\]](page:p-old)\nUse option B" });
  expect([linked?.replyToMessageId, linked?.fromPage]).toEqual([undefined, undefined]);

  // Once sent, the next message is the user's own again.
  await act(async () => noCard.sender().composerRef.current?.addReply("just text"));
  expect(await noCard.sent()).toMatchObject({ text: "just text", fromPage: undefined });
  await act(async () => noCard.root.unmount());
});

it("keeps a reply the user picks after the page's reply lands", async () => {
  const picked = await chat([card("m1", "p-old"), said("m3", "hi")]);
  await picked.tapOnPage("p-old", "Old plan", "Use option B");
  await act(async () => picked.sender().setReplyTarget(said("m3", "hi") as never));
  expect(await picked.sent()).toMatchObject({
    replyToMessageId: "m3",
    text: "Use option B",
    fromPage: undefined,
  });
  await act(async () => picked.root.unmount());
});

it("forgets the page once the user clears its reply from the composer", async () => {
  const cleared = await chat([card("m1", "p-old"), said("m3", "hi")]);
  await cleared.tapOnPage("p-old", "Old plan", "Use option B");
  await act(async () => {
    cleared.sender().composerRef.current?.reset();
    cleared.sender().composerEmptied();
    cleared.sender().composerRef.current?.addReply("something else");
  });
  const sent = await cleared.sent();
  expect(sent).toMatchObject({ text: "something else" });
  expect([sent?.replyToMessageId, sent?.fromPage]).toEqual([undefined, undefined]);

  // Typed after the page's reply, not instead of it, the message still answers the page.
  await cleared.tapOnPage("p-old", "Old plan", "Use option B");
  await act(async () => cleared.sender().composerRef.current?.addReply("now"));
  expect(await cleared.sent()).toMatchObject({ replyToMessageId: "m1", fromPage: true });
  await act(async () => cleared.root.unmount());
});

it("refuses text over the message limit with an alert and keeps the draft", async () => {
  const view = await chat([]);
  try {
    view.sender().composerRef.current?.addReply("a".repeat(THREAD_MESSAGE_TEXT_MAX_LENGTH + 1));
    await act(async () => view.sender().send());
    expect(Alert.alert).toHaveBeenCalledWith(
      "Failed to send message",
      "Messages can be up to 100,000 characters.",
    );
    // The draft is still in the composer: nothing was reset or queued.
    expect(view.sender().composerRef.current?.snapshot().promptText).toHaveLength(
      THREAD_MESSAGE_TEXT_MAX_LENGTH + 1,
    );

    view.sender().composerRef.current?.reset();
    view.sender().composerRef.current?.addReply("a".repeat(THREAD_MESSAGE_TEXT_MAX_LENGTH));
    expect(await view.sent()).toMatchObject({ text: "a".repeat(THREAD_MESSAGE_TEXT_MAX_LENGTH) });
    expect(Alert.alert).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => view.root.unmount());
  }
});

/** Arms a quote of `said("m3", "hi")` with an optional comment, as the quote sheet does. */
async function quote(view: Awaited<ReturnType<typeof chat>>, comment?: string) {
  await act(async () => {
    view.sender().setReplyTarget(said("m3", "hi") as never);
    view.sender().setReplyQuote("hi");
    view.sender().setReplyQuoteComment(comment ?? null);
  });
}

it("sends the comment on the quote, trimmed", async () => {
  const view = await chat([said("m3", "hi")]);
  try {
    await quote(view, "  agreed, but later  ");
    view.sender().composerRef.current?.addReply("Sounds good");
    expect(await view.sent()).toMatchObject({
      text: "Sounds good",
      replyToMessageId: "m3",
      replyQuote: "hi",
      replyQuoteComment: "agreed, but later",
    });
    // The quote and its comment are spent once the message is sent.
    expect(view.sender().replyQuote).toBeNull();
    expect(view.sender().replyQuoteComment).toBeNull();
  } finally {
    await act(async () => view.root.unmount());
  }
});

it("caps the comment on the quote and leaves a blank one out", async () => {
  const view = await chat([said("m3", "hi")]);
  try {
    await quote(view, "c".repeat(REPLY_QUOTE_COMMENT_MAX_LENGTH + 50));
    view.sender().composerRef.current?.addReply("ok");
    const capped = await view.sent();
    expect(capped?.replyQuoteComment).toBe("c".repeat(REPLY_QUOTE_COMMENT_MAX_LENGTH));

    await quote(view, "   ");
    view.sender().composerRef.current?.addReply("ok");
    const blank = await view.sent();
    expect(blank?.replyQuote).toBe("hi");
    expect(blank?.replyQuoteComment).toBeUndefined();
  } finally {
    await act(async () => view.root.unmount());
  }
});

it("sends a quote with no words of its own, comment included", async () => {
  const view = await chat([said("m3", "hi")]);
  try {
    await quote(view, "this one");
    expect(await view.sent()).toMatchObject({
      replyToMessageId: "m3",
      replyQuote: "hi",
      replyQuoteComment: "this one",
      text: undefined,
    });
    // Without a quote, an empty composer still sends nothing.
    expect(await view.sent()).toBeUndefined();
  } finally {
    await act(async () => view.root.unmount());
  }
});

it("never sends a comment without its quote", async () => {
  const view = await chat([said("m3", "hi")]);
  try {
    await act(async () => view.sender().setReplyQuoteComment("orphan"));
    view.sender().composerRef.current?.addReply("plain");
    expect((await view.sent())?.replyQuoteComment).toBeUndefined();
  } finally {
    await act(async () => view.root.unmount());
  }
});

it("counts the quote and its comment toward the message limit", async () => {
  const view = await chat([said("m3", "hi")]);
  try {
    // "hi" and a 3-character comment take 5 characters of the room the text has.
    await quote(view, "abc");
    view.sender().composerRef.current?.addReply("a".repeat(THREAD_MESSAGE_TEXT_MAX_LENGTH - 4));
    await act(async () => view.sender().send());
    expect(Alert.alert).toHaveBeenCalledWith(
      "Failed to send message",
      "Messages can be up to 100,000 characters.",
    );
    // Nothing was spent: the quote and the draft stay for the next try.
    expect(view.sender().replyQuote).toBe("hi");

    view.sender().composerRef.current?.reset();
    view.sender().composerRef.current?.addReply("a".repeat(THREAD_MESSAGE_TEXT_MAX_LENGTH - 5));
    expect(await view.sent()).toMatchObject({ replyQuote: "hi", replyQuoteComment: "abc" });
  } finally {
    await act(async () => view.root.unmount());
  }
});

it("puts cancelled queued messages back in the composer in sent order, with quote and files", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let sender!: Sender;
  let draft = "half typed";
  let pending: { id: string; threadKey: string }[] = [];
  const file = (id: string) => ({
    id,
    name: `${id}.png`,
    mimeType: "image/png",
    contentBase64: "x",
  });
  const queued = (nonce: string, payload: object) => ({
    clientNonce: nonce,
    state: "queued",
    payload: { originThreadKey: "bot-1", attachments: [], replyQuote: null, ...payload },
  });
  const first = queued("n1", {
    displayText: "First",
    replyTargetId: "m-1",
    replyQuote: "alpha",
    replyQuoteComment: "about alpha",
    attachments: [file("a")],
  });
  const second = queued("n2", { displayText: "Second", attachments: [file("b")] });
  const unrelated = queued("n3", { displayText: "Still waiting" });
  const feedback = {
    setError: () => undefined,
    unsentSends: [first, second, unrelated],
    takeBack: vi.fn(async (attempt: { payload: { attachments: object[] } }) => ({
      attachments: attempt.payload.attachments,
      missing: [],
    })),
  };
  function Harness() {
    sender = useThreadSend({
      botId: "bot-1",
      readOnly: false,
      threadKey: "bot-1",
      history: { snapRef: { current: { messages: [said("m-1", "alpha beta")] } } },
      feedback,
      attachments: {
        pendingAttachments: pending,
        setPendingAttachments: (next: (current: typeof pending) => typeof pending) => {
          pending = next(pending);
        },
        setAttachmentNotice: () => undefined,
        importingShare: { current: false },
      },
    } as never);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
  sender.composerRef.current = {
    text: () => draft,
    restore: (text: string) => {
      draft = text;
    },
  } as never;
  try {
    await act(async () => sender.cancelQueued(second as never));
    await act(async () => sender.cancelQueued(first as never));

    expect(draft).toBe("First\n\nSecond\n\nhalf typed");
    expect(sender.replyTarget?.id).toBe("m-1");
    expect(sender.replyQuote).toBe("alpha");
    expect(sender.replyQuoteComment).toBe("about alpha");
    expect(pending.map(({ id, threadKey }) => [id, threadKey])).toEqual([
      ["a", "bot-1"],
      ["b", "bot-1"],
    ]);
    expect(feedback.takeBack).not.toHaveBeenCalledWith(unrelated);
  } finally {
    await act(async () => root.unmount());
  }
});

/** A chat whose queued messages can be cancelled back into the composer and sent again. */
async function queueChat(threadKey = "bot-1") {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let sender!: Sender;
  let draft = "";
  let pending: { id: string; threadKey: string }[] = [];
  const queued = (nonce: string, payload: object) => ({
    clientNonce: nonce,
    state: "queued",
    payload: { originThreadKey: "bot-1", attachments: [], replyQuote: null, ...payload },
  });
  const feedback = {
    setError: () => undefined,
    unsentSends: [] as object[],
    takeBack: vi.fn(async (_attempt: unknown, _stillWanted?: () => boolean) => ({
      attachments: [],
      missing: [] as string[],
    })),
    sendAttempt: (payload: unknown) => ({
      payload,
      clientNonce: "sent",
      artifactIds: new Map(),
      state: "queued",
    }),
    send: async () => undefined,
  };
  const messages = [said("m-1", "alpha beta")];
  let key = threadKey;
  function Harness() {
    sender = useThreadSend({
      botId: key,
      readOnly: false,
      threadKey: key,
      history: {
        snapRef: { current: { messages } },
        pinnedAroundRef: { current: null },
        jumpScrollTarget: { current: null },
      },
      scroll: { follow: () => undefined, behavior: { current: { onOwnSend: () => undefined } } },
      feedback,
      attachments: {
        pendingAttachments: pending,
        setPendingAttachments: (next: (current: typeof pending) => typeof pending) => {
          pending = next(pending);
        },
        setAttachmentNotice: () => undefined,
        importingShare: { current: false },
      },
      mentionBotsRef: { current: [] },
      isCurrentTarget: () => true,
      showLatest: () => undefined,
      markCaughtUp: () => undefined,
    } as never);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(Harness)));
  const composer = {
    text: () => draft,
    restore: (text: string) => {
      draft = text;
    },
    reset: () => {
      draft = "";
    },
    snapshot: () => ({
      promptText: draft,
      mentions: [],
      skill: null,
      replyTargetId: sender.replyTarget?.id,
      replyQuote: sender.replyQuote,
      replyQuoteComment: sender.replyQuoteComment,
      attachmentIds: [],
    }),
  };
  sender.composerRef.current = composer as never;
  return {
    sender: () => sender,
    composer,
    feedback,
    queued,
    draft: () => draft,
    switchTo: async (next: string) => {
      key = next;
      await act(async () => root.render(createElement(Harness)));
    },
    unmount: () => act(async () => root.unmount()),
  };
}

it("sends a restored quote-only message once: a later cancel does not bring its quote back as words", async () => {
  const view = await queueChat();
  try {
    const quoteOnly = view.queued("n1", {
      displayText: "",
      replyTargetId: "m-1",
      replyQuote: "alpha",
      replyQuoteComment: "about alpha",
    });
    const second = view.queued("n2", { displayText: "Second" });
    view.feedback.unsentSends = [quoteOnly, second];
    await act(async () => view.sender().cancelQueued(quoteOnly as never));
    expect(view.sender().replyQuote).toBe("alpha");
    expect(view.draft()).toBe("");

    await act(async () => view.sender().send());
    expect(view.sender().replyQuote).toBeNull();

    await act(async () => view.sender().cancelQueued(second as never));
    expect(view.draft()).toBe("Second");
    expect(view.sender().replyQuote).toBeNull();
  } finally {
    await view.unmount();
  }
});

/** Holds `takeBack` until released, and records whether the chat still wanted the message then. */
function heldTakeBack(view: Awaited<ReturnType<typeof queueChat>>) {
  const gate = deferred<void>();
  const wanted: Array<boolean | undefined> = [];
  view.feedback.takeBack.mockImplementation(async (_attempt, stillWanted) => {
    await gate.promise;
    wanted.push(stillWanted?.());
    return stillWanted && !stillWanted() ? (null as never) : { attachments: [], missing: [] };
  });
  return { release: () => act(async () => gate.resolve()), wanted };
}

it("leaves another chat's composer alone when the screen switches while a cancelled message is read back", async () => {
  const view = await queueChat();
  try {
    const waiting = view.queued("n1", { displayText: "From the first chat" });
    view.feedback.unsentSends = [waiting];
    const held = heldTakeBack(view);
    let cancelling!: Promise<void>;
    act(() => {
      cancelling = view.sender().cancelQueued(waiting as never);
    });
    await view.switchTo("bot-2");
    view.composer.restore("other chat draft");
    await held.release();
    await act(async () => cancelling);

    expect(view.draft()).toBe("other chat draft");
    // The message stays queued in its own chat instead of being taken back.
    expect(held.wanted).toEqual([false]);
  } finally {
    await view.unmount();
  }
});

it("keeps a cancelled message queued when its composer closes while it is read back", async () => {
  const view = await queueChat();
  try {
    const waiting = view.queued("n1", { displayText: "Not lost" });
    view.feedback.unsentSends = [waiting];
    const held = heldTakeBack(view);
    let cancelling!: Promise<void>;
    act(() => {
      cancelling = view.sender().cancelQueued(waiting as never);
    });
    view.sender().composerRef.current = null;
    await held.release();
    await act(async () => cancelling);

    expect(held.wanted).toEqual([false]);
  } finally {
    await view.unmount();
  }
});
