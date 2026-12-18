import { COMMENT_CSS } from "./comment-mode-styles.js";
import { hostMessage } from "./kit/host-messages.js";

/**
 * Comment mode inside the viewer. The compiled page stamps every element with its source range
 * (`data-rk`), and React keeps that stamp on the element's fiber, so a click maps to the source
 * without the stamp having to reach the DOM. The host only ever receives a structured anchor, a
 * short label and a rectangle; it never receives markup.
 */

type Fiber = {
  tag: number;
  return: Fiber | null;
  child: Fiber | null;
  sibling: Fiber | null;
  alternate: Fiber | null;
  memoizedProps: Record<string, unknown> | null;
  stateNode: unknown;
};

export type Rect = { x: number; y: number; width: number; height: number };

/** The part of a comment's anchor the page can know; the host adds the version. */
type FrameAnchor = {
  start: number;
  end: number;
  hash: string;
  component: string;
  /** Which of the elements the same source range drew, in drawing order. */
  occurrence: number;
  /** Child positions from the element down to the picked row or item. */
  path?: number[];
  /** Text the person selected. */
  quote?: string;
};

type Stamped = {
  fiber: Fiber;
  start: number;
  end: number;
  hash: string;
  name: string;
  host: Element;
};

const HOST_COMPONENT = 5;
const STAMP = /^(\d+):(\d+):([0-9a-f]{8}):([\w.$]+)$/;
// Rows, headings and single figures are picked inside the component that draws them; a whole chart is not.
const INNER = "tr,li,h1,h2,h3,h4,h5,h6,[role=row],[role=listitem],.rk-metric";
const INLINE = new Set([
  "a",
  "b",
  "i",
  "em",
  "strong",
  "small",
  "span",
  "code",
  "abbr",
  "label",
  "mark",
  "sub",
  "sup",
  "kbd",
  "br",
]);
const MAX_TRACKED = 64;
const MAX_QUOTE = 200;
const MAX_FLASHES = 40;
// How far an outline stands off the block it marks, so it never hugs the text.
const PAD = 6;
const TEXT_PAD = 3;
const MAX_LABEL = 120;

const normalize = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();

/** What an element says, with its separate text pieces (a figure and its caption) kept apart. */
function labelOf(element: Element) {
  const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const pieces: string[] = [];
  for (let node = words.nextNode(); node; node = words.nextNode())
    pieces.push(node.nodeValue ?? "");
  return normalize(pieces.join(" ")).slice(0, 120);
}

// These read React's own fiber fields, which React does not promise to keep. The tests in
// comment-mode.test.tsx run on the real React, so an upgrade that renames one fails them.
function fiberOf(node: Node): Fiber | null {
  for (const key in node) if (key.startsWith("__reactFiber$")) return (node as never)[key];
  return null;
}

/** The page's current fiber tree: the container's first fiber may be the stale one of two. */
function rootFiber(root: Element): Fiber | null {
  for (const key in root) {
    if (!key.startsWith("__reactContainer$")) continue;
    const container = (root as never)[key] as Fiber;
    return (container.stateNode as { current: Fiber } | null)?.current ?? null;
  }
  return null;
}

function hostOf(fiber: Fiber): Element | null {
  for (let node: Fiber | null = fiber; node; node = node.child) {
    if (node.tag === HOST_COMPONENT) return node.stateNode as Element;
  }
  return null;
}

function stampOf(fiber: Fiber) {
  const value = fiber.memoizedProps?.["data-rk"];
  const match = typeof value === "string" ? STAMP.exec(value) : null;
  return match ? { start: +match[1]!, end: +match[2]!, hash: match[3]!, name: match[4]! } : null;
}

/** Every stamped element of the page now on screen, in drawing order. */
function stampedElements(root: Element): Stamped[] {
  const top = rootFiber(root);
  const found: Stamped[] = [];
  let node = top;
  while (node) {
    const stamp = stampOf(node);
    const host = stamp && hostOf(node);
    if (stamp && host) found.push({ fiber: node, host, ...stamp });
    if (node.child) {
      node = node.child;
      continue;
    }
    while (node && node !== top && !node.sibling) node = node.return;
    node = node && node !== top ? node.sibling : null;
  }
  return found;
}

/** The elements a person means by a block: not the whole page, not a word inside a line. */
function isBlock(name: string, host: Element): boolean {
  if (name === "Page" || INLINE.has(name)) return false;
  const { width, height } = host.getBoundingClientRect();
  // A box with no size at all cannot be pointed at; jsdom has no layout, so it passes.
  return !((width > 0 && width < 24) || (height > 0 && height < 16));
}

type Block = { stamp: Stamped; inner: Element | null; element: Element };

/** The block under a node: the nearest stamped element that is a block, and the row inside it. */
function blockAt(target: Node, root: Element): Block | null {
  const start = target instanceof Element ? target : target.parentElement;
  if (!start || !root.contains(start)) return null;
  let fiber: Fiber | null = null;
  for (let node: Element | null = start; node && !fiber; node = node.parentElement) {
    fiber = fiberOf(node);
  }
  for (let at = fiber; at; at = at.return) {
    const stamp = stampOf(at);
    const host = stamp && hostOf(at);
    if (!stamp || !host?.contains(start) || !isBlock(stamp.name, host)) continue;
    let inner: Element | null = null;
    for (let node: Element | null = start; node && node !== host; node = node.parentElement) {
      if (node.matches(INNER)) {
        inner = node;
        break;
      }
    }
    return { stamp: { fiber: at, host, ...stamp }, inner, element: inner ?? host };
  }
  return null;
}

const rectOf = (box: DOMRect | Element): Rect => {
  const { x, y, width, height } =
    "getBoundingClientRect" in box ? box.getBoundingClientRect() : box;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
};

function pathTo(host: Element, element: Element): number[] {
  const path: number[] = [];
  for (
    let node: Element = element;
    node !== host && node.parentElement;
    node = node.parentElement
  ) {
    path.unshift([...node.parentElement.children].indexOf(node));
  }
  return path;
}

/** Where the quote is drawn inside an element; null when the element no longer says it. */
function quoteRect(element: Element, quote: string): Rect | null {
  if (!normalize(element.textContent).includes(quote)) return null;
  const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = words.nextNode() as Text | null; node; node = words.nextNode() as Text | null) {
    const at = node.data.indexOf(quote);
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + quote.length);
    return rectOf(range.getBoundingClientRect());
  }
  return rectOf(element);
}

type Tracked = FrameAnchor & {
  id: string;
  n: number;
  state: "queued" | "pinned" | "working";
  label?: string;
};

function trackedAnchors(value: unknown): Tracked[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_TRACKED).flatMap((item): Tracked[] => {
    const a = item as Partial<Tracked> | null;
    return a &&
      typeof a.id === "string" &&
      Number.isInteger(a.start) &&
      Number.isInteger(a.end) &&
      typeof a.hash === "string" &&
      typeof a.component === "string" &&
      Number.isInteger(a.occurrence) &&
      (a.path === undefined || (Array.isArray(a.path) && a.path.every(Number.isInteger))) &&
      (a.quote === undefined || typeof a.quote === "string") &&
      (a.label === undefined || typeof a.label === "string") &&
      Number.isInteger(a.n) &&
      (a.state === "queued" || a.state === "pinned" || a.state === "working")
      ? [
          {
            id: a.id,
            start: a.start!,
            end: a.end!,
            hash: a.hash,
            component: a.component,
            occurrence: a.occurrence!,
            path: a.path,
            quote: a.quote?.slice(0, MAX_QUOTE),
            label: a.label?.slice(0, MAX_LABEL),
            n: a.n!,
            state: a.state,
          },
        ]
      : [];
  });
}

/** The rows and single figures inside a block, not its headings. */
const rowsIn = (block: Element) =>
  [...block.querySelectorAll(INNER)].filter((row) => !row.matches("h1,h2,h3,h4,h5,h6"));

type Placed = { element: Element; rect: Rect };

/** The picked row or words inside a block found again, or null when the block no longer has them. */
function within(base: Element | undefined, anchor: Tracked): Placed | null {
  let element: Element | undefined = base;
  for (const index of anchor.path ?? []) element = element?.children[index];
  if (!element) return null;
  // A row someone moved still says what it said: follow it among its neighbours.
  if (!anchor.quote && anchor.path?.length && anchor.label && labelOf(element) !== anchor.label) {
    const moved = [...(element.parentElement?.children ?? [])].find(
      (sibling) => labelOf(sibling) === anchor.label,
    );
    if (moved) element = moved;
  }
  const rect = anchor.quote ? quoteRect(element, anchor.quote) : rectOf(element);
  return rect && { element, rect };
}

/**
 * Where a tracked anchor is drawn now, found as the server finds it: its range and text, else the
 * one place in the source with the same text. A block that is no longer there, or that several
 * could be, is not drawn: its marker drops.
 */
function place(all: Stamped[], anchor: Tracked): Placed | null {
  const same = all.filter((s) => s.hash === anchor.hash);
  const exact = same.filter((s) => s.start === anchor.start && s.end === anchor.end);
  const ranges = new Set(same.map((s) => `${s.start}:${s.end}`));
  const found = exact.length ? exact : ranges.size === 1 ? same : [];
  return within(found[anchor.occurrence]?.host, anchor);
}

function post(message: object) {
  window.parent?.postMessage(message, "*");
}

/** Puts `box` over a rectangle of the page, `pad` off it and rounded like the element it marks. */
function lay(box: HTMLElement, rect: Rect, element: Element | null, pad: number) {
  const radius = element ? Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) : 0;
  Object.assign(box.style, {
    left: `${rect.x + scrollX - pad}px`,
    top: `${rect.y + scrollY - pad}px`,
    width: `${rect.width + pad * 2}px`,
    height: `${rect.height + pad * 2}px`,
    borderRadius: `${Math.max((radius || 0) + pad, 10)}px`,
  });
}

const SMALL_FIGURE = 32;

const MAX_BLOCK_BARS = 4;
const BAR_HEIGHT = 14;
/** Bar widths as a share of the space they sit in, varied so the lines do not look stamped. */
const BAR_WIDTHS = [0.7, 0.45, 0.85, 0.55];
const CHART_BARS = [1, 0.7, 0.45];

/**
 * What a skeleton replaces in a block: its text-bearing elements and large drawings. A row's every
 * cell is one; in any other block the first words and any heading stay as its title.
 */
function skeletonOf(host: Element): { text: Element[]; figures: Element[] } {
  const leaves = [host, ...host.querySelectorAll("*")].filter(
    (element) =>
      !element.firstElementChild && normalize(element.textContent) && !element.closest("svg"),
  );
  const text =
    leaves.length > 1 && !host.matches("tr,[role=row],li")
      ? leaves.slice(1).filter((element) => !element.matches("h1,h2,h3,h4,h5,h6,[role=heading]"))
      : leaves;
  // Icons stay as they are.
  const figures = [...host.querySelectorAll("svg")].filter(
    (svg) =>
      !svg.parentElement?.closest("svg") && svg.getBoundingClientRect().height > SMALL_FIGURE,
  );
  return { text, figures };
}

/** The page-space rectangles of the bars drawn in place of `host`'s body. */
function barRects(host: Element, text: Element[], figures: Element[]): Rect[] {
  const rects: Rect[] = [];
  const row = host.matches("tr,[role=row]");
  text.slice(0, row ? undefined : MAX_BLOCK_BARS).forEach((element, index) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const line = document.createRange();
    line.selectNodeContents(element);
    const first = line.getClientRects()[0] ?? box;
    const inline = style.display.startsWith("inline");
    const left = inline ? first.left : box.left + Number.parseFloat(style.paddingLeft || "0");
    const right = inline ? first.right : box.right - Number.parseFloat(style.paddingRight || "0");
    const space = Math.max(0, right - left);
    const width = Math.min(
      space,
      Math.max(40, space * (BAR_WIDTHS[index % BAR_WIDTHS.length] ?? 1)),
    );
    const end = style.textAlign === "right" || style.textAlign === "end";
    rects.push({
      x: (end ? right - width : left) + scrollX,
      y: first.top + first.height / 2 - BAR_HEIGHT / 2 + scrollY,
      width,
      height: BAR_HEIGHT,
    });
  });
  const figure = figures[0]?.getBoundingClientRect();
  if (figure) {
    const inset = Math.min(16, figure.width / 8);
    for (const [index, share] of CHART_BARS.entries()) {
      rects.push({
        x: figure.left + inset + scrollX,
        y: figure.top + inset + index * BAR_HEIGHT * 2 + scrollY,
        width: (figure.width - inset * 2) * share,
        height: BAR_HEIGHT,
      });
    }
  }
  return rects;
}

/** A CSS colour as red, green and blue, whatever notation the browser resolved it to. */
function channels(color: string): [number, number, number] | undefined {
  const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!pixel) return undefined;
  pixel.fillStyle = color;
  pixel.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = pixel.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/** Starts listening for the host's comment messages; the page's root is `root`. */
export function startCommentMode(root: Element) {
  const style = document.createElement("style");
  style.textContent = COMMENT_CSS;
  document.head.append(style);
  const outline = document.createElement("div");
  outline.className = "rk-pick";
  const layer = document.createElement("div");
  layer.hidden = true;
  document.documentElement.append(outline, layer);
  const drawn = new Map<string, { box: HTMLElement; badge: HTMLElement }>();
  const skeletons = new Map<Element, HTMLElement[]>();
  let tracked: Tracked[] = [];
  let reported = "";
  let scheduled = false;
  let on = false;

  /** The page's accent as the browser resolves it. */
  const accent = () => {
    layer.style.color = "var(--rk-accent)";
    return channels(getComputedStyle(layer).color);
  };

  /** Draws each tracked block: its outline and badge, and bars over a block being changed. */
  const draw = (found: Map<string, Placed | null>) => {
    const showing = new Set<string>();
    const busy = new Set<Element>();
    for (const anchor of tracked) {
      const at = found.get(anchor.id);
      if (!on || !at) continue;
      showing.add(anchor.id);
      let mark = drawn.get(anchor.id);
      if (!mark) {
        const box = document.createElement("div");
        const badge = document.createElement("span");
        badge.className = "rk-badge";
        box.className = "rk-mark";
        box.append(badge);
        layer.append(box);
        mark = { box, badge };
        drawn.set(anchor.id, mark);
      }
      mark.box.dataset.state = anchor.state;
      mark.box.toggleAttribute("data-text", Boolean(anchor.quote));
      mark.badge.hidden = anchor.state === "pinned";
      if (mark.badge.textContent !== String(anchor.n)) mark.badge.textContent = String(anchor.n);
      lay(mark.box, at.rect, anchor.quote ? null : at.element, anchor.quote ? TEXT_PAD : PAD);
      if (anchor.state === "working" && !anchor.quote) busy.add(at.element);
    }
    for (const [id, mark] of drawn) {
      if (showing.has(id)) continue;
      mark.box.remove();
      drawn.delete(id);
    }
    for (const element of root.querySelectorAll("[data-rk-working]")) {
      if (busy.has(element)) continue;
      element.removeAttribute("data-rk-working");
      for (const bar of element.querySelectorAll("[data-rk-bar]"))
        bar.removeAttribute("data-rk-bar");
    }
    for (const [element, bars] of skeletons) {
      if (busy.has(element)) continue;
      for (const bar of bars) bar.remove();
      skeletons.delete(element);
    }
    for (const element of busy) {
      if (!element.hasAttribute("data-rk-working")) element.setAttribute("data-rk-working", "");
      const { text, figures } = skeletonOf(element);
      for (const hidden of [...text, ...figures]) {
        if (!hidden.hasAttribute("data-rk-bar")) hidden.setAttribute("data-rk-bar", "");
      }
      // Bars are reused between draws so their shimmer does not restart as the page scrolls.
      const bars = skeletons.get(element) ?? [];
      const rects = barRects(element, text, figures);
      while (bars.length > rects.length) bars.pop()?.remove();
      while (bars.length < rects.length) {
        const bar = document.createElement("div");
        bar.className = "rk-skel";
        layer.append(bar);
        bars.push(bar);
      }
      for (const [index, rect] of rects.entries()) {
        Object.assign(bars[index]?.style ?? {}, {
          left: `${rect.x}px`,
          top: `${rect.y}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
        });
      }
      skeletons.set(element, bars);
    }
  };

  const report = () => {
    scheduled = false;
    const all = stampedElements(root);
    const found = new Map(tracked.map((anchor) => [anchor.id, place(all, anchor)]));
    draw(found);
    const color = accent();
    if (!on && !tracked.length) return;
    const rects = Object.fromEntries(tracked.map((a) => [a.id, found.get(a.id)?.rect ?? null]));
    const next = JSON.stringify({ rects, color });
    if (next === reported) return;
    reported = next;
    post({ type: "rakazo-page:comment-rects", rects, ...(color ? { accent: color } : {}) });
  };
  const schedule = () => {
    if (scheduled || (!tracked.length && !drawn.size)) return;
    scheduled = true;
    requestAnimationFrame(report);
  };
  addEventListener("scroll", schedule, { capture: true, passive: true });
  addEventListener("resize", schedule);
  new MutationObserver(schedule).observe(root, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
  });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(schedule).observe(document.body);

  const hover = (event: Event) => {
    const block = event.target instanceof Node ? blockAt(event.target, root) : null;
    outline.toggleAttribute("data-show", Boolean(block));
    if (block) lay(outline, rectOf(block.element), block.element, PAD);
  };
  const hideOutline = () => outline.removeAttribute("data-show");
  const pick = (target: Node, quote?: string, box?: DOMRect) => {
    const block = blockAt(target, root);
    if (!block) return;
    const { stamp, inner, element } = block;
    const occurrence = stampedElements(root)
      .filter((s) => s.start === stamp.start && s.end === stamp.end)
      .findIndex((s) => s.fiber === stamp.fiber || s.fiber === stamp.fiber.alternate);
    const anchor: FrameAnchor = {
      start: stamp.start,
      end: stamp.end,
      hash: stamp.hash,
      component: stamp.name,
      occurrence: Math.max(0, occurrence),
      ...(quote ? { quote } : {}),
      ...(!quote && inner ? { path: pathTo(stamp.host, inner) } : {}),
    };
    post({
      type: "rakazo-page:comment-pick",
      anchor,
      label: labelOf(element),
      rect: rectOf(box ?? element),
    });
  };
  const click = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    // The click that ends a text selection belongs to the selection, which `select` picks.
    if (!getSelection()?.isCollapsed) return;
    if (event.target instanceof Node) pick(event.target);
  };
  const select = () => {
    // After the browser has settled the selection this mouse-up made.
    setTimeout(() => {
      const selection = getSelection();
      const quote = normalize(selection?.toString() ?? "").slice(0, MAX_QUOTE);
      if (!selection || selection.isCollapsed || !quote) return;
      const range = selection.getRangeAt(0);
      pick(range.commonAncestorContainer, quote, range.getBoundingClientRect());
    });
  };
  const events: [string, EventListener][] = [
    ["pointermove", hover],
    ["scroll", hideOutline],
    // The pointer leaving the frame (onto the host's controls) takes the hover outline with it.
    [
      "pointerout",
      (event) => {
        if (!(event as PointerEvent).relatedTarget) hideOutline();
      },
    ],
    // A press starts afresh, so only a drag that selected text leaves one for its click to skip.
    ["mousedown", () => getSelection()?.removeAllRanges()],
    ["click", click],
    ["mouseup", select],
  ];
  const setMode = (next: boolean) => {
    on = next;
    layer.hidden = !on;
    document.documentElement.toggleAttribute("data-rk-comment", on);
    hideOutline();
    for (const [type, listener] of events) {
      if (on) document.addEventListener(type, listener, true);
      else document.removeEventListener(type, listener, true);
    }
    reported = "";
    report();
  };

  addEventListener("message", (event) => {
    const data = hostMessage(event);
    if (data?.type === "rakazo-page:comment-mode") setMode(data.on === true);
    else if (data?.type === "rakazo-page:comment-track") {
      tracked = trackedAnchors(data.anchors);
      reported = "";
      report();
    }
  });

  /** Fades a 2px accent outline and tint over a changed block or figure, then removes itself. */
  const flash = (rect: Rect, element: Element, pad: number) => {
    const mark = document.createElement("div");
    mark.className = "rk-flash";
    lay(mark, rect, element, pad);
    mark.addEventListener("animationend", () => mark.remove());
    document.documentElement.append(mark);
    setTimeout(() => mark.remove(), 3500);
  };

  /** The words each element holds directly, so a changed figure is found where it is drawn. */
  const ownTexts = () => {
    const texts = new Map<Element, string>();
    for (const element of root.querySelectorAll("*")) {
      const own = [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join("")
        .trim();
      if (own) texts.set(element, own);
    }
    return texts;
  };

  return {
    texts: ownTexts,
    /** Flashes each element whose own words differ from `before`, new ones included. */
    flashTextChanges(before: Map<Element, string>) {
      const changed = [...ownTexts()].filter(([element, text]) => before.get(element) !== text);
      for (const [element] of changed.slice(0, MAX_FLASHES))
        flash(rectOf(element), element, TEXT_PAD);
    },
    /** The source text of every element now drawn and what each row says, for `flashChanged`. */
    hashes: () => ({
      hashes: new Set(stampedElements(root).map((s) => s.hash)),
      rows: new Set(rowsIn(root).map(labelOf)),
    }),
    /**
     * Flashes the blocks drawn from source text that was not there before: the changed elements
     * that hold no other changed element, each lifted to the block around it. In a block where
     * only some rows or figures are new, those are what flashes.
     */
    flashChanged(before: { hashes: Set<string>; rows: Set<string> }) {
      const fresh = stampedElements(root).filter((s) => !before.hashes.has(s.hash));
      const hosts = new Set(fresh.map((s) => s.host));
      const blocks = new Set<Element>();
      for (const s of fresh) {
        if ([...hosts].some((other) => other !== s.host && s.host.contains(other))) continue;
        const block = blockAt(s.host, root);
        if (block) blocks.add(block.stamp.host);
      }
      const marked = [...blocks].flatMap((block) => {
        const rows = rowsIn(block);
        const added = rows.filter((row) => !before.rows.has(labelOf(row)));
        return added.length && added.length < rows.length ? added : [block];
      });
      for (const element of marked.slice(0, MAX_FLASHES)) flash(rectOf(element), element, PAD);
    },
  };
}
