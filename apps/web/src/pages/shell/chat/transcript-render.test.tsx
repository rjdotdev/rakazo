// @vitest-environment jsdom
import type { MessageBlock, MessageReaction, ThreadMessage } from "@rakazo/contracts";
import { act, useCallback, useMemo, useRef } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpc } from "../../../lib/query/rpc";
import { PointPanelContext } from "../point-ask/point-panel-context";
import { pointPanelParts } from "../point-ask/point-panel-parts";
import { Transcript } from "./transcript";

const messageRenders = vi.hoisted(() => new Map<string, number>());

vi.mock("./message-view", async () => {
  const { createPortal } = await import("react-dom");
  const { createElement, memo } = await import("react");
  return {
    MessageView: memo(function MessageView({
      message,
      separateAnswers,
    }: {
      message: { id: string };
      separateAnswers?: ReadonlySet<MessageBlock>;
    }) {
      messageRenders.set(message.id, (messageRenders.get(message.id) ?? 0) + 1);
      return createElement("div", {
        "data-testid": `message-${message.id}`,
        "data-separate-answer": separateAnswers ? "linked" : undefined,
        children:
          message.id === "second" ? createPortal(<div data-testid="popup" />, document.body) : null,
      });
    }),
  };
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  messageRenders.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  HTMLElement.prototype.scrollTo = () => undefined;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function message(id: string, text: string): ThreadMessage {
  return {
    id,
    threadId: "thread",
    seq: 1,
    role: "bot",
    createdAt: "2026-10-30T12:00:00.000Z",
    blocks: [{ kind: "text", text }],
  };
}

function Host({
  messages,
  onReply,
  onReact,
  waitingRunIds,
  meId,
  running = false,
}: {
  messages: ThreadMessage[];
  onReply?: (message: ThreadMessage) => void;
  onReact?: (message: ThreadMessage, reaction: MessageReaction) => Promise<boolean>;
  running?: boolean;
  waitingRunIds?: ReadonlySet<string>;
  meId?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const artifactTarget = useMemo(() => ({ botId: "bot" }), []);
  const none = useMemo(() => new Set<string>(), []);
  const reply = useCallback(() => undefined, []);
  const resolved = useCallback(async () => undefined, []);
  const quote = useCallback(() => undefined, []);
  const peer = useCallback(() => undefined, []);
  const refresh = useCallback(async () => undefined, []);
  const answer = useCallback(async () => undefined, []);
  const react = useCallback(async () => true, []);
  return (
    <Transcript
      rpc={rpc}
      scrollRef={scrollRef}
      scrollRequest={null}
      onScrollRequestHandled={reply}
      followRequest={0}
      artifactTarget={artifactTarget}
      transcript={{
        messages,
        folded: new Map(),
        markerOf: new Map(),
        mergedInto: new Map(),
      }}
      showToolActivity={false}
      olderCursor={null}
      unreadAfterSeq={null}
      loadingOlder={false}
      answerableAskIds={none}
      dismissableAskIds={none}
      running={running}
      workingBots={[]}
      onLoadOlder={reply}
      onOpenBot={reply}
      onAnswer={answer}
      onReply={onReply ?? reply}
      onMarkUnread={reply}
      onQuote={quote}
      onReact={onReact ?? react}
      waitingRunIds={waitingRunIds ?? none}
      meId={meId}
      onJumpToMessage={reply}
      onOpenPeerMessages={peer}
      peerBot={peer}
      onRefresh={refresh}
      onBotChanged={refresh}
      onAddRoutine={quote}
      voiceReady={false}
      speakingMessageId={null}
      callHoldsSpeaker={false}
      onSpeak={reply}
      onOpenComputer={reply}
      onReleaseComputer={resolved}
    />
  );
}

it.each([false, true])(
  "leaves an unchanged message unrendered when a later one updates (mentions: %s)",
  (withMentions) => {
    const kept = message("kept", "Earlier");
    const announcement: ThreadMessage = {
      ...message("announcement", ""),
      blocks: [{ kind: "child_bot", botId: "child", name: "Planner", status: "created" }],
    };
    const earlier = withMentions ? [announcement, kept] : [kept];
    const live = message("progress:run", "Draft");
    act(() => root.render(<Host messages={[...earlier, live]} />));
    expect(messageRenders.get("kept")).toBe(1);
    expect(messageRenders.get("progress:run")).toBe(1);

    act(() =>
      root.render(<Host messages={[...earlier, message("progress:run", "Draft continues")]} />),
    );
    expect(messageRenders.get("kept")).toBe(1);
    expect(messageRenders.get("progress:run")).toBe(2);
    if (withMentions) {
      expect(messageRenders.has("announcement")).toBe(false);
      const renamed: ThreadMessage = {
        ...announcement,
        blocks: [{ kind: "child_bot", botId: "child", name: "Writer", status: "created" }],
      };
      act(() => root.render(<Host messages={[renamed, kept, live]} />));
      expect(messageRenders.get("kept")).toBe(2);
    }
  },
);

it("redraws a page card's reply only when a newer card supersedes it", () => {
  const card = (id: string, version: number): ThreadMessage => ({
    ...message(id, ""),
    botId: "bot",
    blocks: [{ kind: "page", pageId: "page", version, title: "Plan" }],
  });
  const reply = { ...message("reply", "Here is the plan"), botId: "bot" };
  const earlier = [card("card", 1), reply];
  act(() => root.render(<Host messages={[...earlier, message("progress:run", "Draft")]} />));
  act(() =>
    root.render(<Host messages={[...earlier, message("progress:run", "Draft continues")]} />),
  );
  expect(messageRenders.has("card")).toBe(false);
  expect(messageRenders.get("reply")).toBe(1);

  act(() => root.render(<Host messages={[...earlier, card("card-2", 2)]} />));
  expect(messageRenders.get("reply")).toBe(2);
});

it.each(["Build a plan", "👍"])(
  "only marks a question's answer as repeated while its user message is visible (%s)",
  (answer) => {
    const question: ThreadMessage = {
      ...message("question", ""),
      blocks: [
        {
          kind: "ask",
          text: "What next?",
          status: "answered",
          answer,
          answerMessageId: "reply",
        },
      ],
    };
    const reply: ThreadMessage = {
      ...message("reply", answer),
      replyToMessageId: question.id,
      role: "user",
      seq: 2,
    };
    act(() => root.render(<Host messages={[question]} />));
    expect(
      container
        .querySelector('[data-testid="message-question"]')
        ?.getAttribute("data-separate-answer"),
    ).toBeNull();
    act(() => root.render(<Host messages={[question, reply]} />));
    expect(
      container
        .querySelector('[data-testid="message-question"]')
        ?.getAttribute("data-separate-answer"),
    ).toBe("linked");
    act(() => root.render(<Host messages={[question]} />));
    expect(
      container
        .querySelector('[data-testid="message-question"]')
        ?.getAttribute("data-separate-answer"),
    ).toBeNull();
  },
);

it("animates a reaction that lands while the chat is open, not the ones already there", () => {
  const target = message("target", "Hello");
  const reaction = (id: string, emoji: string): ThreadMessage => ({
    ...message(id, emoji),
    seq: 2,
    role: "user",
    replyToMessageId: "target",
  });
  const motions = () =>
    [...container.querySelectorAll("[data-testid=message-reactions] [data-motion]")].map((chip) =>
      chip.getAttribute("data-motion"),
    );
  act(() => root.render(<Host messages={[target, reaction("r1", "👍")]} />));
  expect(motions()).toEqual(["still"]);
  act(() => root.render(<Host messages={[target, reaction("r1", "👍"), reaction("r2", "🎉")]} />));
  expect(motions()).toEqual(["still", "enter"]);
  act(() => root.render(<Host messages={[target]} />));
  expect(motions()).toEqual(["exit", "exit"]);
});

it("replies to the swiped message on release and leaves controls alone", () => {
  const target = message("second", "Reply here");
  const reply = vi.fn();
  act(() =>
    root.render(<Host messages={[message("pending:first", "Sending"), target]} onReply={reply} />),
  );
  const bubble = container.querySelector('[data-testid="message-second"]')!;
  const button = document.createElement("button");
  const audio = document.createElement("audio");
  const video = document.createElement("video");
  audio.controls = video.controls = true;
  bubble.append(button, audio, video);
  function touch(node: Element, type: string, pageX: number) {
    const points = [{ pageX, pageY: 100 } as Touch];
    return node.dispatchEvent(
      new TouchEvent(type, {
        cancelable: true,
        bubbles: true,
        touches: type === "touchend" ? [] : points,
        changedTouches: points,
      }),
    );
  }
  for (const node of [
    button,
    audio,
    video,
    document.querySelector('[data-testid="popup"]')!,
    container.querySelector('[data-testid="message-pending:first"]')!,
  ]) {
    touch(node, "touchstart", 100);
    expect(touch(node, "touchend", 170)).toBe(true);
  }
  touch(bubble, "touchstart", 100);
  touch(bubble, "touchmove", 170);
  document.body.dispatchEvent(
    new TouchEvent("touchstart", { bubbles: true, touches: [{}, {}] as Touch[] }),
  );
  touch(bubble, "touchend", 170);
  touch(bubble, "touchstart", 100);
  touch(bubble, "touchmove", 170);
  expect(reply).not.toHaveBeenCalled();
  touch(bubble, "touchend", 170);
  expect(reply).toHaveBeenCalledExactlyOnceWith(target);
  reply.mockClear();
  button.dataset.messageAttachment = "";
  const photo = document.createElement("img");
  button.append(photo);
  touch(photo, "touchstart", 100);
  expect(touch(photo, "touchend", 100)).toBe(true);
  expect(reply).not.toHaveBeenCalled();
  touch(photo, "touchstart", 100);
  touch(photo, "touchmove", 170);
  expect(touch(photo, "touchend", 170)).toBe(false);
  expect(reply).toHaveBeenCalledExactlyOnceWith(target);
});

it("shows only the pointed exchange in the point panel, the bot alone first and then dots before what it is doing", () => {
  const at = (id: string, seq: number): ThreadMessage => ({ ...message(id, id), seq });
  const show = (live?: MessageBlock[]) =>
    act(() =>
      root.render(
        <PointPanelContext value={{ icons: new Map(), since: 5, ...pointPanelParts }}>
          <Host
            messages={[
              at("old", 3),
              at("asked", 5),
              at("answer", 6),
              ...(live ? [{ ...at("progress:run", 0), blocks: live }] : []),
            ]}
            running
          />
        </PointPanelContext>,
      ),
    );
  const working = () => container.querySelector<HTMLElement>('[data-testid="point-working"]');
  const dots = () => working()?.querySelector(':scope > [aria-hidden="true"]');
  show();
  expect(container.querySelector('[data-testid="message-old"]')).toBeNull();
  for (const id of ["asked", "answer"])
    expect(container.querySelector(`[data-testid="message-${id}"]`)).not.toBeNull();
  expect(container.textContent).not.toContain("Open in Rakazo");
  expect(working()?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe("Thinking…");
  expect(working()?.textContent).toBe("");
  expect(dots()).toBeNull();
  show([{ kind: "progress", text: "Using service: Linear", activity: true }]);
  expect(working()?.textContent).toBe("Working in Linear");
  expect(dots()?.children).toHaveLength(3);
  expect(working()?.querySelector('[role="img"]')).toBeNull();
  show([{ kind: "steps", steps: [{ label: "Used Linear", count: 1 }] }]);
  expect(working()?.textContent).toBe("Putting it together");
  expect(dots()?.children).toHaveLength(3);
});

function tap(node: Element, time: number, pageX = 100) {
  const points = [{ pageX, pageY: 100 } as Touch];
  const init = { bubbles: true, changedTouches: points };
  const start = new TouchEvent("touchstart", { ...init, touches: points });
  const end = new TouchEvent("touchend", { ...init, touches: [] });
  Object.defineProperty(start, "timeStamp", { value: time });
  Object.defineProperty(end, "timeStamp", { value: time + 50 });
  node.dispatchEvent(start);
  node.dispatchEvent(end);
}

it("does not pair taps on two different messages", () => {
  const react = vi.fn(async () => true);
  act(() =>
    root.render(
      <Host messages={[message("first", "One"), message("second", "Two")]} onReact={react} />,
    ),
  );
  tap(container.querySelector('[data-testid="message-first"]')!, 0);
  tap(container.querySelector('[data-testid="message-second"]')!, 150);
  expect(react).not.toHaveBeenCalled();
});

it("ignores a double tap beside the bubble", () => {
  const react = vi.fn(async () => true);
  act(() => root.render(<Host messages={[message("second", "Like me")]} onReact={react} />));
  const row = container.querySelector('[data-message-id="second"]')!;
  tap(row, 0);
  tap(row, 150);
  expect(react).not.toHaveBeenCalled();
});

it("sends one like while the first is unresolved and allows a retry after it fails", async () => {
  let settle!: () => void;
  const react = vi
    .fn<(message: ThreadMessage, reaction: MessageReaction) => Promise<boolean>>()
    .mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (settle = () => resolve(false))),
    )
    .mockResolvedValue(true);
  act(() => root.render(<Host messages={[message("second", "Like me")]} onReact={react} />));
  const bubble = container.querySelector('[data-testid="message-second"]')!;
  tap(bubble, 0);
  tap(bubble, 150);
  tap(bubble, 1000);
  tap(bubble, 1150);
  expect(react).toHaveBeenCalledTimes(1);
  await act(async () => settle());
  tap(bubble, 2000);
  tap(bubble, 2150);
  expect(react).toHaveBeenCalledTimes(2);
});

it("offers no like on a message whose run waits for the user", () => {
  const react = vi.fn(async () => true);
  const waiting = { ...message("second", "Pick one"), runId: "run-1" };
  act(() =>
    root.render(<Host messages={[waiting]} onReact={react} waitingRunIds={new Set(["run-1"])} />),
  );
  const bubble = container.querySelector('[data-testid="message-second"]')!;
  tap(bubble, 0);
  tap(bubble, 150);
  expect(react).not.toHaveBeenCalled();
});

it("likes a reactable message on a double tap and leaves other taps alone", () => {
  const target = message("second", "Like me");
  const react = vi.fn(async () => true);
  act(() =>
    root.render(<Host messages={[message("progress:1", "Working"), target]} onReact={react} />),
  );
  const bubble = container.querySelector('[data-testid="message-second"]')!;
  const progress = container.querySelector('[data-testid="message-progress:1"]')!;
  tap(progress, 0);
  tap(progress, 150);
  tap(bubble, 1000);
  expect(react).not.toHaveBeenCalled();
  tap(bubble, 2000);
  tap(bubble, 3000, 200);
  expect(react).not.toHaveBeenCalled();
  tap(bubble, 4000);
  tap(bubble, 4150);
  expect(react).toHaveBeenCalledExactlyOnceWith(target, "👍");
});

it("keeps a successful like suppressed before the transcript shows it", async () => {
  const react = vi.fn(async () => true);
  act(() => root.render(<Host messages={[message("second", "Like me")]} onReact={react} />));
  const bubble = container.querySelector('[data-testid="message-second"]')!;
  tap(bubble, 0);
  tap(bubble, 150);
  await act(async () => {});
  tap(bubble, 2000);
  tap(bubble, 2150);
  expect(react).toHaveBeenCalledTimes(1);
});

it("allows a new like after the acknowledged like is removed", async () => {
  const target = message("second", "Like me");
  const mine: ThreadMessage = {
    ...message("mine", "👍"),
    role: "user",
    replyToMessageId: "second",
    author: { id: "me", name: "Me" },
  };
  const react = vi.fn(async () => true);
  act(() => root.render(<Host messages={[target]} onReact={react} meId="me" />));
  const bubble = container.querySelector('[data-testid="message-second"]')!;
  tap(bubble, 0);
  tap(bubble, 150);
  await act(async () => {});
  act(() => root.render(<Host messages={[target, mine]} onReact={react} meId="me" />));
  act(() => root.render(<Host messages={[target]} onReact={react} meId="me" />));
  tap(bubble, 2000);
  tap(bubble, 2150);
  expect(react).toHaveBeenCalledTimes(2);
});

it("likes a message another participant already liked", () => {
  const target = message("second", "Like me");
  const theirs: ThreadMessage = {
    ...message("theirs", "👍"),
    role: "user",
    replyToMessageId: "second",
    author: { id: "other", name: "Other" },
  };
  const react = vi.fn(async () => true);
  act(() => root.render(<Host messages={[target, theirs]} onReact={react} meId="me" />));
  const bubble = container.querySelector('[data-testid="message-second"]')!;
  tap(bubble, 0);
  tap(bubble, 150);
  expect(react).toHaveBeenCalledExactlyOnceWith(target, "👍");
});

it("does not like on a double tap of an attachment button", () => {
  const react = vi.fn(async () => true);
  const file: ThreadMessage = {
    ...message("second", "x"),
    blocks: [{ kind: "text", text: "x" }],
  };
  act(() => root.render(<Host messages={[file]} onReact={react} />));
  const bubble = container.querySelector('[data-testid="message-second"]')!;
  const button = document.createElement("button");
  button.setAttribute("data-message-attachment", "");
  bubble.appendChild(button);
  tap(button, 0);
  tap(button, 150);
  expect(react).not.toHaveBeenCalled();
});
