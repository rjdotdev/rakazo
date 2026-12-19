import type {
  PageFrameAnchor as FrameAnchor,
  PageRect as Rect,
  PageTrackedAnchor as Tracked,
} from "@rakazo/contracts";
import { hostMessage } from "./kit/host-messages.js";

type Fiber = {
  tag: number;
  return: Fiber | null;
  child: Fiber | null;
  sibling: Fiber | null;
  memoizedProps: Record<string, unknown> | null;
  stateNode: unknown;
};

type Stamped = {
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
const INLINE = "a,b,i,em,strong,small,span,code,abbr,label,mark,sub,sup,kbd,br";
const MAX_TRACKED = 64;
const MAX_QUOTE = 200;
const MAX_FLASHES = 40;
// How far an outline stands off the block it marks, so it never hugs the text.
const PAD = 6;
const TEXT_PAD = 3;

const normalize = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();

function labelOf(element: Element) {
  const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const pieces: string[] = [];
  for (let node = words.nextNode(); node; node = words.nextNode())
    pieces.push(node.nodeValue ?? "");
  return normalize(pieces.join(" ")).slice(0, 120);
}

// These read React's own fiber fields, which React does not promise to keep. The tests in
// comment-mode.test.tsx run on the real React, so an upgrade that renames one fails them.
function rootFiber(root: Element): Fiber | null {
  for (const key in root) {
    if (!key.startsWith("__reactContainer$")) continue;
    const container = (root as never)[key] as Fiber;
    return (container.stateNode as { current: Fiber } | null)?.current ?? null;
  }
  return null;
}

function stamped(fiber: Fiber): Stamped | null {
  const value = fiber.memoizedProps?.["data-rk"];
  const match = typeof value === "string" ? STAMP.exec(value) : null;
  if (!match) return null;
  let node: Fiber | null = fiber;
  while (node && node.tag !== HOST_COMPONENT) node = node.child;
  return node
    ? {
        start: +match[1]!,
        end: +match[2]!,
        hash: match[3]!,
        name: match[4]!,
        host: node.stateNode as Element,
      }
    : null;
}

function stampedElements(root: Element): Stamped[] {
  const top = rootFiber(root);
  const found: Stamped[] = [];
  let node = top;
  while (node) {
    const stamp = stamped(node);
    if (stamp) found.push(stamp);
    if (node.child) {
      node = node.child;
      continue;
    }
    while (node && node !== top && !node.sibling) node = node.return;
    node = node && node !== top ? node.sibling : null;
  }
  return found;
}

function isBlock(name: string, host: Element): boolean {
  if (name === "Page" || (host.localName === name && host.matches(INLINE))) return false;
  const { width, height } = host.getBoundingClientRect();
  // A box with no size at all cannot be pointed at; jsdom has no layout, so it passes.
  return !((width > 0 && width < 24) || (height > 0 && height < 16));
}

function blockAt(target: Node, all: Stamped[]) {
  const start = target instanceof Element ? target : target.parentElement;
  if (!start) return null;
  let stamp: Stamped | undefined;
  for (const item of all) {
    if (item.host.contains(start) && isBlock(item.name, item.host)) stamp = item;
  }
  if (!stamp) return null;
  const row = start.closest(INNER);
  const inner = row && row !== stamp.host && stamp.host.contains(row) ? row : null;
  return { stamp, inner, element: inner ?? stamp.host };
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

function trackedAnchors(value: unknown): Tracked[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_TRACKED)
    .filter(
      (a) =>
        a &&
        typeof a.id === "string" &&
        Number.isInteger(a.occurrence) &&
        (a.path === undefined || Array.isArray(a.path)) &&
        (!a.quote || typeof a.quote === "string") &&
        Number.isInteger(a.n) &&
        (a.state === "queued" || a.state === "working" || a.state === "pinned"),
    );
}

type Placed = { element: Element; rect: Rect };

function place(all: Stamped[], anchor: Tracked): Placed | null {
  const same = all.filter((s) => s.hash === anchor.hash);
  const exact = same.filter((s) => s.start === anchor.start && s.end === anchor.end);
  const ranges = new Set(same.map((s) => `${s.start}:${s.end}`));
  const found = exact.length ? exact : ranges.size === 1 ? same : [];
  let element: Element | undefined = found[anchor.occurrence]?.host;
  for (const index of anchor.path ?? []) element = element?.children[index];
  if (!element) return null;
  const rect = anchor.quote ? quoteRect(element, anchor.quote) : rectOf(element);
  return rect && { element, rect };
}

function post(message: object) {
  window.parent?.postMessage(message, "*");
}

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

export function startCommentMode(root: Element) {
  let visible: Stamped[] | undefined;
  const elements = () => (visible ??= stampedElements(root));
  const outline = document.createElement("div");
  outline.className = "rk-pick";
  const layer = document.createElement("div");
  layer.hidden = true;
  document.documentElement.append(outline, layer);
  const drawn = new Map<string, { box: HTMLElement; badge: HTMLElement }>();
  let tracked: Tracked[] = [];
  let reported = "";
  let scheduled = false;
  let on = false;

  const draw = (found: Map<string, Placed | null>) => {
    for (const [id, mark] of drawn) {
      if (on && found.get(id)) continue;
      mark.box.remove();
      drawn.delete(id);
    }
    for (const anchor of tracked) {
      const at = found.get(anchor.id);
      if (!on || !at) continue;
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
      mark.box.classList.toggle("rk-skel", anchor.state === "working" && !anchor.quote);
      mark.badge.hidden = anchor.state === "pinned";
      if (mark.badge.textContent !== String(anchor.n)) mark.badge.textContent = String(anchor.n);
      lay(mark.box, at.rect, anchor.quote ? null : at.element, anchor.quote ? TEXT_PAD : PAD);
    }
  };

  const report = () => {
    scheduled = false;
    const all = elements();
    const found = new Map(tracked.map((anchor) => [anchor.id, place(all, anchor)]));
    draw(found);
    if (!on && !tracked.length) return;
    const rects = Object.fromEntries(tracked.map((a) => [a.id, found.get(a.id)?.rect ?? null]));
    const next = JSON.stringify(rects);
    if (next === reported) return;
    reported = next;
    post({ type: "rakazo-page:comment-rects", rects });
  };
  const schedule = () => {
    if (scheduled || (!tracked.length && !drawn.size)) return;
    scheduled = true;
    requestAnimationFrame(report);
  };
  addEventListener("scroll", schedule, { capture: true, passive: true });
  addEventListener("resize", schedule);
  new MutationObserver(() => {
    visible = undefined;
    schedule();
  }).observe(root, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
  });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(schedule).observe(document.body);

  const hover = (event: Event) => {
    const block = event.target instanceof Node ? blockAt(event.target, elements()) : null;
    outline.toggleAttribute("data-show", Boolean(block));
    if (block) lay(outline, rectOf(block.element), block.element, PAD);
  };
  const hideOutline = () => outline.removeAttribute("data-show");
  const pick = (target: Node, quote?: string, box?: DOMRect) => {
    const block = blockAt(target, elements());
    if (!block) return;
    const { stamp, inner, element } = block;
    const occurrence = elements()
      .filter((s) => s.start === stamp.start && s.end === stamp.end)
      .indexOf(stamp);
    const anchor: FrameAnchor = {
      start: stamp.start,
      end: stamp.end,
      hash: stamp.hash,
      component: stamp.name,
      occurrence: Math.max(0, occurrence),
      ...(quote ? { quote } : {}),
      ...(inner ? { path: pathTo(stamp.host, inner) } : {}),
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
      if (!on) return;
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

  const flash = (rect: Rect, element: Element, pad: number) => {
    const mark = document.createElement("div");
    mark.className = "rk-flash";
    lay(mark, rect, element, pad);
    mark.addEventListener("animationend", () => mark.remove());
    document.documentElement.append(mark);
    setTimeout(() => mark.remove(), 3500);
  };

  return {
    hashes: () => new Set(elements().map((s) => s.hash)),
    flashChanged(before: Set<string>) {
      visible = undefined;
      const all = elements();
      const fresh = all.filter((s) => !before.has(s.hash));
      const blocks = new Set<Element>();
      for (const { host } of fresh) {
        if (fresh.some((s) => s.host !== host && host.contains(s.host))) continue;
        const block = blockAt(host, all);
        if (block) blocks.add(block.stamp.host);
        if (blocks.size === MAX_FLASHES) break;
      }
      for (const element of blocks) flash(rectOf(element), element, PAD);
    },
  };
}
