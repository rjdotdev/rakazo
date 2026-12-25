// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PendingAttachment } from "../../lib/thread/send/thread-attachments";
import { ThreadComposerDock } from "./thread-composer-dock";

type Move = { translationX: number; translationY: number };
type Layout = { nativeEvent: { layout: { x: number; y: number; width: number; height: number } } };
const pan = vi.hoisted(() => ({
  start: (_event: { x: number; y: number }) => {},
  update: (_event: Move) => {},
  end: (_event: Move, _success: boolean) => {},
}));
const files = vi.hoisted(() => new Map<Element, (event: Layout) => void>());

vi.mock("react-native", () => {
  const View = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    I18nManager: { isRTL: false },
    Image: () => null,
    Platform: { OS: "ios" },
    Pressable: View,
    ScrollView: View,
    StyleSheet: { absoluteFill: {} },
    Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    View,
  };
});
vi.mock("react-native-gesture-handler", () => {
  const gesture = {
    enabled: () => gesture,
    activateAfterLongPress: () => gesture,
    onStart: (callback: typeof pan.start) => {
      pan.start = callback;
      return gesture;
    },
    onUpdate: (callback: typeof pan.update) => {
      pan.update = callback;
      return gesture;
    },
    onEnd: (callback: typeof pan.end) => {
      pan.end = callback;
      return gesture;
    },
  };
  return {
    Gesture: { Pan: () => gesture },
    GestureDetector: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({
      children,
      layout,
      onLayout,
    }: {
      children?: ReactNode;
      layout?: object;
      onLayout?: (event: Layout) => void;
    }) => (
      <div
        data-file={layout ? "" : undefined}
        ref={(element) => {
          if (element && layout && onLayout) files.set(element, onLayout);
        }}
      >
        {children}
      </div>
    ),
  },
  interpolate: () => 0,
  LinearTransition: {},
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
}));
vi.mock("react-native-worklets", () => ({
  scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../lib/appearance/appearance", () => ({ mobileTokens: () => ({}) }));
vi.mock("../../lib/native/haptics", () => ({ hapticImpact: vi.fn() }));
vi.mock("../../lib/thread/thread-message-text", () => ({ previewMessageText: () => "" }));
vi.mock("../composer/composer-reply-preview", () => ({ ComposerReplyPreview: () => null }));
vi.mock("../composer/reply-dismiss-button", () => ({ ReplyDismissButton: () => null }));
vi.mock("../native/glass-surface", () => ({ GlassSurface: () => null }));
vi.mock("../native/native-symbol", () => ({ NativeSymbol: () => null }));
vi.mock("./quote-sheet", () => ({ QuoteSheet: () => null }));
vi.mock("./thread-edge-fade", () => ({ ThreadEdgeFade: () => null }));

let container: HTMLElement;
let root: Root;
const onMove = vi.fn();

function render(names: string[]) {
  const attachments = names.map(
    (name): PendingAttachment => ({
      id: name,
      name,
      mimeType: "text/plain",
      contentBase64: "aGk=",
      threadKey: "bot-a",
    }),
  );
  act(() =>
    root.render(
      <ThreadComposerDock
        hidden={false}
        keyboardProgress={{ value: 0 } as never}
        columnPadding={{} as never}
        topInset={0}
        notice={null}
        onHeight={() => {}}
        replyTarget={null}
        authorOf={() => ""}
        replyQuotes={[]}
        onRemoveQuote={() => {}}
        onCommentQuote={() => {}}
        onDismissReply={() => {}}
        attachmentNotice={null}
        attachments={attachments}
        onRemoveAttachment={() => {}}
        onMoveAttachment={onMove}
      >
        {null}
      </ThreadComposerDock>,
    ),
  );
  measure();
}
const row = () => [...container.querySelectorAll("[data-file]")];
const order = () => row().map((element) => element.textContent);

/** Lays the files out in one line, "wide" three times as wide as the others. */
function measure() {
  let x = 0;
  for (const element of row()) {
    const width = element.textContent === "wide" ? 300 : 100;
    files.get(element)!({ nativeEvent: { layout: { x, y: 0, width, height: 40 } } });
    x += width;
  }
}
function drag(translationX: number) {
  act(() => pan.update({ translationX, translationY: 0 }));
  measure();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onMove.mockClear();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("makes room while a file is dragged and moves it once, at the drop", () => {
  render(["a", "wide", "c"]);
  act(() => pan.start({ x: 50, y: 20 }));
  drag(120);
  expect(order()).toEqual(["wide", "a", "c"]);
  // The places have changed under the finger; a small move must not swap them back.
  drag(121);
  expect(order()).toEqual(["wide", "a", "c"]);
  drag(390);
  expect(order()).toEqual(["wide", "c", "a"]);
  expect(onMove).not.toHaveBeenCalled();
  act(() => pan.end({ translationX: 390, translationY: 0 }, true));
  expect(onMove).toHaveBeenCalledExactlyOnceWith("a", "c");
});

it.each([
  ["it is cancelled", () => {}, false],
  ["a file is added", () => render(["a", "b", "c", "d"]), true],
  ["a file is removed", () => render(["a", "b"]), true],
])("goes back to the real order when %s", (_, change, success) => {
  render(["a", "b", "c"]);
  act(() => pan.start({ x: 50, y: 20 }));
  drag(100);
  expect(order()).toEqual(["b", "a", "c"]);
  change();
  act(() => pan.end({ translationX: 100, translationY: 0 }, success));
  expect(order().slice(0, 2)).toEqual(["a", "b"]);
  expect(onMove).not.toHaveBeenCalled();
});
