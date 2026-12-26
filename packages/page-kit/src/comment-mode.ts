import type { PageMark } from "@rakazo/contracts";
import type { PageCommentItem, PagePick, PageRect } from "@rakazo/core/page-comments";
import { sliceWellFormed } from "@rakazo/core/slice-well-formed";
import { fingerprint } from "./fingerprint.js";
import { hostMessage } from "./kit/host-messages.js";

type Fiber = {
  tag: number;
  return: Fiber | null;
  child: Fiber | null;
  sibling: Fiber | null;
  memoizedProps: Record<string, unknown> | null;
  stateNode: unknown;
};

/** `copy` is a fingerprint of what the list entry says that it is drawn from. */
type Marked = Omit<PageMark, "copies"> & { host: Element; copy?: string };

const HOST_COMPONENT = 5;
const MARK = /^(\d+):(\d+):([0-9a-f]{8}):([\w.$]+)$/;
/** Picked inside the block that draws them. A chart has none of these, so it is picked whole. */
const INNER = "tr,li,h1,h2,h3,h4,h5,h6,[role=row],[role=listitem],.rk-metric";
const INLINE = "a,b,i,em,strong,small,span,code,abbr,label,mark,sub,sup,kbd,br";
const MIN_WIDTH = 24;
const MIN_HEIGHT = 16;
/** The host checks both again; these keep its messages small. */
const MAX_ITEMS = 65;
const MAX_TEXT = 200;
const MAX_CHANGED = 40;
const CHANGED_MS = 2_600;
/** How far an outline stands off its block. */
const PAD = 5;
const TEXT_PAD = 2;

const clean = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();

function textOf(element: Element): string {
  const words = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const pieces: string[] = [];
  for (let node = words.nextNode(); node; node = words.nextNode())
    pieces.push(node.nodeValue ?? "");
  // A picture or a chart has no words of its own, only the ones that describe it.
  const text =
    clean(pieces.join(" ")) ||
    clean(element.getAttribute("aria-label")) ||
    clean(element.querySelector("[alt],[aria-label]")?.getAttribute("alt") ?? null) ||
    clean(element.querySelector("[aria-label]")?.getAttribute("aria-label") ?? null);
  return sliceWellFormed(text, MAX_TEXT);
}

// A component need not pass its mark on to what it draws, so marks are read from React's own
// tree, which React does not promise to keep. comment-mode.test.tsx runs on the real React.
function rootFiber(root: Element): Fiber | null {
  for (const key in root) {
    if (!key.startsWith("__reactContainer$")) continue;
    const container = (root as never)[key] as Fiber;
    return (container.stateNode as { current: Fiber } | null)?.current ?? null;
  }
  return null;
}

function readMark(value: unknown, host: Element | null | undefined): Marked[] {
  const match = typeof value === "string" ? MARK.exec(value) : null;
  if (!match || !host) return [];
  return [{ start: +match[1]!, end: +match[2]!, hash: match[3]!, name: match[4]!, host }];
}

function marksOf(fiber: Fiber): Marked[] {
  const props = fiber.memoizedProps;
  if (!props?.["data-rk"]) return [];
  let node: Fiber | null = fiber;
  while (node && node.tag !== HOST_COMPONENT) node = node.child;
  const host = node?.stateNode as Element | undefined;
  const says = props["data-rk-entry"];
  const copy = Array.isArray(says) ? { copy: fingerprint(JSON.stringify(says)) } : {};
  return [
    ...readMark(props["data-rk"], host).map((mark) => ({ ...mark, ...copy })),
    ...readMark(props["data-rk-title"], host?.querySelector(".rk-title")),
    ...readMark(props["data-rk-summary"], host?.querySelector(".rk-summary")),
  ];
}

/** Every marked element on the page, each before the ones inside it. */
function markedElements(root: Element): Marked[] {
  const top = rootFiber(root);
  const found: Marked[] = [];
  let node = top;
  while (node) {
    for (const mark of marksOf(node)) {
      // A component that hands all its props on carries its mark twice, on one drawn element.
      const twice = found.some(
        ({ start, end, host }) => start === mark.start && end === mark.end && host === mark.host,
      );
      if (!twice) found.push(mark);
    }
    if (node.child) {
      node = node.child;
      continue;
    }
    while (node && node !== top && !node.sibling) node = node.return;
    node = node && node !== top ? node.sibling : null;
  }
  return found;
}

function isBlock({ name, host }: Marked): boolean {
  if (name === "Page" || (host.localName === name && host.matches(INLINE))) return false;
  const { width, height } = host.getBoundingClientRect();
  return !((width > 0 && width < MIN_WIDTH) || (height > 0 && height < MIN_HEIGHT));
}

const copies = (all: readonly Marked[], { start, end }: Pick<PageMark, "start" | "end">) =>
  all.filter((mark) => mark.start === start && mark.end === end);

function blockAt(target: Node, all: readonly Marked[]) {
  const start = target instanceof Element ? target : target.parentElement;
  if (!start) return null;
  const around = all.filter((item) => item.host.contains(start));
  const blocks = around.filter(isBlock);
  let mark = blocks[blocks.length - 1];
  if (!mark) return null;
  // A component used in several places is commented on where it is used, not in the code they share.
  while (copies(all, mark).length > 1) {
    const { start: from, end: to } = mark;
    const root = around.findIndex((item) => item.start <= from && item.end >= to);
    const use = around[root - 1];
    if (!use || !isBlock(use) || copies(all, around[root]!).length === 1) break;
    mark = use;
  }
  const part = start.closest(INNER);
  const inner = part && part !== mark.host && mark.host.contains(part) ? part : null;
  return { mark, inner, element: inner ?? mark.host };
}

function rectOf(box: DOMRect | Element): PageRect {
  const { x, y, width, height } = box instanceof Element ? box.getBoundingClientRect() : box;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function pathTo(host: Element, element: Element): number[] {
  const path: number[] = [];
  for (let node = element; node !== host && node.parentElement; node = node.parentElement)
    path.unshift([...node.parentElement.children].indexOf(node));
  return path;
}

/** Where the picked words stand; around the whole block when they run over several pieces. */
function wordsRect(element: Element, quote: string): PageRect {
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

const isIndex = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;

function commentItems(value: unknown): PageCommentItem[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_ITEMS)
    .filter(
      (item) =>
        item &&
        typeof item.id === "string" &&
        isIndex(item.start) &&
        isIndex(item.end) &&
        (item.repeat === undefined || isIndex(item.repeat)) &&
        (item.copy === undefined || typeof item.copy === "string") &&
        (item.path === undefined || (Array.isArray(item.path) && item.path.every(isIndex))) &&
        (item.words === undefined || typeof item.words === "string"),
    );
}

/** The copy a comment is on: by its entry, else by its number on the page. */
const copyOf = (same: readonly Marked[], { copy, repeat }: { copy?: unknown; repeat?: unknown }) =>
  typeof copy === "string" ? same.find((mark) => mark.copy === copy) : same[Number(repeat ?? 0)];

type Placed = { element: Element; rect: PageRect };

function place(all: readonly Marked[], item: PageCommentItem): Placed | null {
  let element: Element | undefined = copyOf(
    copies(all, item).filter((mark) => mark.hash === item.hash),
    item,
  )?.host;
  for (const index of item.path ?? []) element = element?.children[index];
  // Inside a closed fold or another tab there is nothing to outline until it opens.
  if (!element || element.checkVisibility?.({ visibilityProperty: true }) === false) return null;
  return {
    element,
    rect: item.words === undefined ? rectOf(element) : wordsRect(element, item.words),
  };
}

function post(message: object) {
  window.parent?.postMessage(message, "*");
}

function lay(box: HTMLElement | SVGElement, rect: PageRect, pad: number) {
  Object.assign(box.style, {
    left: `${rect.x + scrollX - pad}px`,
    top: `${rect.y + scrollY - pad}px`,
    width: `${rect.width + pad * 2}px`,
    height: `${rect.height + pad * 2}px`,
  });
}

const radiusOf = (element: Element) =>
  Math.max((Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0) + PAD, 8);

/** What the button on selected words does while comment mode is on. */
export type WordPicker = { on: boolean; pick: (words: string, range: Range) => void };

/**
 * Lets the owner point at a block or words of the page. The host turns it on, says which places
 * have comments and draws what is written there; the page never sees those words.
 */
export function startCommentMode(root: Element, words: WordPicker) {
  let known: Marked[] | undefined;
  const elements = () => (known ??= markedElements(root));
  const outline = document.createElement("div");
  outline.className = "rk-pick";
  document.documentElement.append(outline);
  const drawn = new Map<string, HTMLElement>();
  let items: PageCommentItem[] = [];
  let reported = "";
  let scrolled = -1;
  let scheduled = false;

  const report = () => {
    scheduled = false;
    if (scrolled !== scrollY) {
      scrolled = scrollY;
      post({ type: "rakazo-page:scroll", top: Math.max(0, Math.round(scrollY)) });
    }
    if (!items.length && !drawn.size && !reported) return;
    const all = items.length ? elements() : [];
    const places = items.map((item) => ({ item, at: place(all, item) }));
    const kept = new Set(places.filter(({ at }) => at).map(({ item }) => item.id));
    for (const [id, box] of drawn) {
      if (kept.has(id)) continue;
      box.remove();
      drawn.delete(id);
    }
    for (const { item, at } of places) {
      if (!at) continue;
      let box = drawn.get(item.id);
      if (!box) {
        box = document.createElement("div");
        box.className = "rk-commented";
        drawn.set(item.id, box);
        document.documentElement.append(box);
      }
      const isWords = item.words !== undefined;
      lay(box, at.rect, isWords ? TEXT_PAD : PAD);
      box.style.borderRadius = `${isWords ? 4 : radiusOf(at.element)}px`;
    }
    const message = {
      type: "rakazo-page:comment-places",
      places: places.map(({ item, at }) => ({ id: item.id, rect: at?.rect ?? null })),
    };
    const next = JSON.stringify(message);
    if (next === reported) return;
    reported = items.length ? next : "";
    post(message);
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(report);
  };
  addEventListener("scroll", schedule, { capture: true, passive: true });
  addEventListener("resize", schedule);
  new MutationObserver(() => {
    known = undefined;
    if (items.length) schedule();
  }).observe(root, { childList: true, characterData: true, subtree: true, attributes: true });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(schedule).observe(document.body);

  const hideOutline = () => outline.removeAttribute("data-show");
  const pick = (target: Node, quote?: string, range?: Range) => {
    const all = elements();
    const block = blockAt(target, all);
    if (!block) return;
    const { mark, inner, element } = block;
    const same = copies(all, mark);
    const path = inner ? pathTo(mark.host, inner) : undefined;
    const picked: PagePick = {
      spot: {
        start: mark.start,
        end: mark.end,
        hash: mark.hash,
        ...(same.length > 1 ? { repeat: same.indexOf(mark) } : {}),
        ...(mark.copy ? { copy: mark.copy } : {}),
        text: quote === undefined ? textOf(element) : sliceWellFormed(quote, MAX_TEXT),
      },
      ...(path ? { path } : {}),
      ...(quote === undefined ? {} : { words: true }),
    };
    hideOutline();
    post({
      type: "rakazo-page:comment-pick",
      ...picked,
      rect: rectOf(range?.getBoundingClientRect() ?? element),
    });
  };
  // Words that run on into other blocks belong to the block they start in, up to its end.
  words.pick = (text, range) => {
    const host = blockAt(range.startContainer, elements())?.mark.host;
    if (!host || host.contains(range.endContainer)) {
      pick(range.commonAncestorContainer, clean(text), range);
      return;
    }
    const inside = range.cloneRange();
    inside.setEnd(host, host.childNodes.length);
    pick(inside.commonAncestorContainer, clean(inside.toString()) || undefined, inside);
  };

  const onWordButton = (event: Event) =>
    event.target instanceof Element && Boolean(event.target.closest(".rk-selection-comment"));
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const events: [string, (event: Event) => void][] = [
    [
      "pointermove",
      (event) => {
        if ((event as PointerEvent).pointerType === "touch") return;
        const block = event.target instanceof Node ? blockAt(event.target, elements()) : null;
        outline.toggleAttribute("data-show", Boolean(block));
        if (!block) return;
        lay(outline, rectOf(block.element), PAD);
        outline.style.borderRadius = `${radiusOf(block.element)}px`;
      },
    ],
    ["scroll", hideOutline],
    [
      "pointerout",
      (event) => {
        if (!(event as PointerEvent).relatedTarget) hideOutline();
      },
    ],
    [
      "click",
      (event) => {
        if (onWordButton(event)) return;
        stop(event);
        // The click that ends a selection belongs to it; its own button picks the words.
        if (getSelection()?.isCollapsed === false) return;
        if (event.target instanceof Node) pick(event.target);
      },
    ],
    ["submit", stop],
    ["dragstart", stop],
    // Pressing a control acts before the click does: a slider, a menu, a chart that follows it.
    [
      "pointerdown",
      (event) => {
        if (!onWordButton(event)) event.stopImmediatePropagation();
      },
    ],
    [
      "mousedown",
      (event) => {
        if (event.target instanceof Element && event.target.closest("input,select,textarea"))
          event.preventDefault();
      },
    ],
  ];
  const setMode = (on: boolean) => {
    if (on === words.on) return;
    words.on = on;
    document.documentElement.toggleAttribute("data-rk-comment", on);
    hideOutline();
    for (const [type, listener] of events) {
      if (on) document.addEventListener(type, listener, true);
      else document.removeEventListener(type, listener, true);
    }
  };
  addEventListener("keydown", (event) => {
    if (
      event.repeat ||
      event.altKey ||
      !event.shiftKey ||
      !(event.metaKey || event.ctrlKey) ||
      event.key.toLowerCase() !== "c"
    )
      return;
    event.preventDefault();
    post({ type: "rakazo-page:comment-key" });
  });

  const outlineChanged = (
    marks: readonly (Pick<PageMark, "start" | "end"> & { repeat?: unknown; copy?: unknown })[],
  ) => {
    known = undefined;
    const all = elements();
    const blocks = new Set<Element>();
    for (const mark of marks) {
      const same = copies(all, mark);
      const one = isIndex(mark.repeat) ? copyOf(same, mark) : undefined;
      for (const { host } of one ? [one] : same) {
        const block = blockAt(host, all);
        if (block) blocks.add(block.mark.host);
      }
    }
    for (const element of [...blocks].slice(0, MAX_CHANGED)) {
      const box = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      const line = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      box.setAttribute("class", "rk-changed");
      box.setAttribute("aria-hidden", "true");
      line.setAttribute("pathLength", "1");
      line.setAttribute("rx", String(radiusOf(element)));
      box.append(line);
      lay(box, rectOf(element), PAD);
      document.documentElement.append(box);
      setTimeout(() => box.remove(), CHANGED_MS);
    }
  };
  /** Takes over from the version before it: the same place on the page, then what changed. */
  const resume = (top: number | undefined, changed: unknown) => {
    document.documentElement.setAttribute("data-rk-still", "");
    let tries = 30;
    const settle = () => {
      if (top !== undefined) scrollTo({ top, behavior: "instant" });
      // Charts and pictures may still be making the page as tall as it was.
      if (top !== undefined && Math.abs(scrollY - top) > 1 && --tries > 0) {
        requestAnimationFrame(settle);
        return;
      }
      if (Array.isArray(changed))
        outlineChanged(
          changed
            .slice(0, MAX_CHANGED)
            .filter((mark) => mark && isIndex(mark.start) && isIndex(mark.end)),
        );
    };
    settle();
  };

  addEventListener("message", (event) => {
    const data = hostMessage(event);
    if (data?.type === "rakazo-page:comments") {
      setMode(data.on === true);
      items = commentItems(data.items);
      // A host that starts to listen now has not heard where the page is scrolled to.
      scrolled = -1;
      report();
    } else if (data?.type === "rakazo-page:resume") {
      resume(isIndex(data.top) ? (data.top as number) : undefined, data.changed);
    }
  });
}
