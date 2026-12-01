// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import type { Mock } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuoteStack, useQuoteStackExpanded } from "./quote-stack";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  }),
}));

let container: HTMLDivElement;
let root: Root;
let jump: Mock<(words: string) => void>;

const bodies = ["First words", "Second words", "Third words", "Fourth words", "Fifth words"];

function Harness({ count }: { count: number }) {
  const [expanded, setExpanded] = useState(false);
  const shown = bodies.slice(0, count);
  return (
    <QuoteStack
      count={count}
      front={<span>{shown[0]}</span>}
      expanded={expanded}
      onExpandedChange={setExpanded}
      row={
        <ul data-testid="row">
          {shown.map((words) => (
            <li key={words}>
              <button type="button" onClick={() => jump(words)}>
                {words}
              </button>
            </li>
          ))}
        </ul>
      }
    />
  );
}

function render(count: number) {
  act(() => root.render(<Harness count={count} />));
}

const one = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const all = (testId: string) => [
  ...container.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`),
];
const toggle = () => one("quote-stack-toggle")!;
const click = (element: Element) =>
  act(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  jump = vi.fn<(words: string) => void>();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("QuoteStack", () => {
  it("rests as one readable card with a See all button above it", () => {
    render(3);

    const front = one("quote-stack-front")!;
    expect(front.textContent).toBe("First words");
    expect(front.getAttribute("aria-hidden")).toBeNull();
    expect(toggle().textContent).toContain("See all");
    expect(one("row")).toBeNull();
  });

  it("peeks at most two blank cards behind the front one, hidden from assistive tech and inert", () => {
    render(5);

    const backs = all("quote-stack-back");
    // The front card cuts across the cards behind, so they carry no words it could slice.
    expect(backs.map((back) => back.textContent)).toEqual(["", ""]);
    for (const back of backs) {
      expect(back.getAttribute("aria-hidden")).toBe("true");
      expect(back.hasAttribute("inert")).toBe(true);
    }
  });

  it("puts See all at the end of the band the cards behind peek into, beside them", () => {
    render(3);

    expect(toggle().parentElement).toBe(one("quote-stack"));
    expect(toggle().className).toMatch(/\bcol-start-2\b.*\brow-start-1\b/);
  });

  it("leaves room below the resting stack, so it does not touch the bubble under it", () => {
    render(3);

    expect(one("quote-stack")!.className).toMatch(/\bmb-1\.5\b/);
  });

  it("shows how many quotes the stack holds on its toggle", () => {
    render(5);

    expect(toggle().textContent).toBe("See all 5");
  });

  it("names the toggle with the count and points it at the region it opens", () => {
    render(4);

    expect(toggle().tagName).toBe("BUTTON");
    expect(toggle().getAttribute("aria-label")).toBe("Show all 4 quotes");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    const region = document.getElementById(toggle().getAttribute("aria-controls")!);
    expect(region?.contains(one("quote-stack-front"))).toBe(true);
  });

  it("opens into the row from the toggle and folds back, keeping focus on the toggle", () => {
    render(3);
    toggle().focus();

    click(toggle());
    expect(one("row")).not.toBeNull();
    expect(one("quote-stack-front")).toBeNull();
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(toggle().getAttribute("aria-label")).toBe("Fold quotes");
    expect(toggle().textContent).toContain("Fold");
    expect(document.activeElement).toBe(toggle());
    expect(document.getElementById(toggle().getAttribute("aria-controls")!)).toContain(one("row"));

    click(toggle());
    expect(one("row")).toBeNull();
    expect(one("quote-stack-front")).not.toBeNull();
    expect(document.activeElement).toBe(toggle());
  });

  it("opens when the stack itself is clicked, without jumping to a quote", () => {
    render(3);

    click(one("quote-stack-front")!);

    expect(one("row")).not.toBeNull();
    expect(jump).not.toHaveBeenCalled();
  });

  it("lets a card in the open row do its own job", () => {
    render(3);
    click(toggle());

    click(one("row")!.querySelector("button")!);

    expect(jump).toHaveBeenCalledWith("First words");
  });

  it("keeps its open state across an unmount, by key", () => {
    function Keyed() {
      const [expanded, setExpanded] = useQuoteStackExpanded("message-1");
      return (
        <QuoteStack
          count={2}
          front={<span>a</span>}
          expanded={expanded}
          onExpandedChange={setExpanded}
          row={<ul data-testid="row" />}
        />
      );
    }
    act(() => root.render(<Keyed />));
    click(toggle());
    act(() => root.render(<div />));

    act(() => root.render(<Keyed />));

    expect(one("row")).not.toBeNull();
    click(toggle());
    expect(one("row")).toBeNull();
  });

  it("shows a single quote as a plain card, with no stack and no toggle", () => {
    render(1);

    expect(one("quote-stack")).toBeNull();
    expect(one("quote-stack-toggle")).toBeNull();
    expect(one("row")).not.toBeNull();
  });
});

describe("the stack's motion", () => {
  const css = readFileSync(path.join(import.meta.dirname, "../../../styles.css"), "utf8");
  const rules = css.slice(css.indexOf(".rk-quote-stack"));

  it("keeps the cards behind in the column beside See all, the front card across both", () => {
    expect(rules).toMatch(
      /\.rk-quote-stack \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\) auto;\s*grid-template-rows: 28px auto;/,
    );
    const back = rules.slice(rules.indexOf(".rk-quote-stack-back {"));
    expect(back.slice(0, back.indexOf("}"))).toMatch(/grid-column: 1;\s*grid-row: 1 \/ -1;/);
    expect(rules).toMatch(
      /\[data-testid="quote-stack-front"\] \{\s*grid-column: 1 \/ -1;\s*grid-row: 2;/,
    );
  });

  it("fans out on hover only where there is a pointer that hovers, and on keyboard focus", () => {
    expect(rules).toMatch(/@media \(hover: hover\)[^{]*\{\s*\.rk-quote-stack:hover/);
    expect(rules).toContain(".rk-quote-stack:has(:focus-visible)");
  });

  it("fills the cards behind with an opaque mix of the app's surfaces, never see-through", () => {
    const back = rules.slice(rules.indexOf(".rk-quote-stack-back {"));
    const block = back.slice(0, back.indexOf("}"));
    expect(block).toMatch(
      /background-color: color-mix\(in oklab, var\(--muted\) \d+%, var\(--background\)\);/,
    );
    expect(rules).not.toMatch(/\.rk-quote-stack[^{]*\{[^}]*opacity:/);
  });

  it("moves instantly when motion is reduced", () => {
    expect(rules).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.rk-quote-stack-back\s*\{\s*transition: none;/,
    );
  });

  it("fits four whole cards in a wide row, and the edge of a fifth when there is one", () => {
    const wide = css.slice(css.indexOf("@container (min-width: 36rem)"));
    expect(wide).toMatch(
      /\.rk-quote-row > li:not\(:only-child\)\s*\{\s*width: calc\(\(100cqi - 1\.5rem\) \/ 4\);/,
    );
    expect(wide).toMatch(
      /\.rk-quote-row:has\(> li:nth-child\(5\)\) > li\s*\{\s*width: calc\(\(100cqi - 4\.5rem\) \/ 4\);/,
    );
  });

  it("lets a lone card behind peek as far as two do together", () => {
    expect(rules).toMatch(
      /\.rk-quote-stack-cards:not\(:has\(\[data-depth="2"\]\)\) \.rk-quote-stack-back\s*\{\s*--rk-stack-peek: 28px;/,
    );
  });

  it("mirrors the fan in a right-to-left stack", () => {
    expect(rules).toContain('[dir="rtl"] .rk-quote-stack-back');
  });
});
