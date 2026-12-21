// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PullRequestPreviews } from "./markdown.web";
import { ChatMarkdown, PullRequestPreviewsContext } from "./markdown.web";

afterEach(() => {
  vi.restoreAllMocks();
});

async function renderMarkdown(
  markdown: string,
  source: PullRequestPreviews | null,
  streaming = false,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <PullRequestPreviewsContext.Provider value={source}>
        <ChatMarkdown streaming={streaming}>{markdown}</ChatMarkdown>
      </PullRequestPreviewsContext.Provider>,
    );
  });
  return {
    container,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it("delegates a sole bare PR link preserving the original validated href", async () => {
  const renderSole = vi.fn<PullRequestPreviews["renderSole"]>(({ href, paused }) => (
    <div data-testid="pr-sole" data-href={href} data-paused={String(paused)} />
  ));
  const renderList = vi.fn(() => null);
  const href = "https://github.com/acme/app/pull/101?diff=unified#discussion_r1";
  const view = await renderMarkdown(href, { renderSole, renderList });

  const card = view.container.querySelector("[data-testid='pr-sole']");
  expect(card?.getAttribute("data-href")).toBe(href);
  expect(card?.getAttribute("data-paused")).toBe("false");
  expect(renderList).not.toHaveBeenCalled();
  await view.cleanup();
});

it("keeps prose paragraph and passes canonical id plus original href for inline links", async () => {
  const renderSole = vi.fn(() => null);
  const renderList = vi.fn<PullRequestPreviews["renderList"]>(({ entries, paused }) => (
    <div data-testid="pr-list" data-paused={String(paused)}>
      {entries.map((entry) => (
        <span key={entry.id} data-href={entry.href} data-canonical={entry.canonicalUrl} />
      ))}
    </div>
  ));
  const view = await renderMarkdown(
    "Please review https://github.com/acme/app/pull/102#discussion_r2 soon.",
    { renderSole, renderList },
  );

  expect(view.container.querySelector("p")?.textContent).toContain("Please review");
  const item = view.container.querySelector("[data-testid='pr-list'] span");
  expect(item?.getAttribute("data-href")).toBe(
    "https://github.com/acme/app/pull/102#discussion_r2",
  );
  expect(item?.getAttribute("data-canonical")).toBe("https://github.com/acme/app/pull/102");
  expect(view.container.querySelector("[data-testid='pr-list']")?.getAttribute("data-paused")).toBe(
    "false",
  );
  await view.cleanup();
});

it("skips PR URLs inside inline code and passes paused=true while streaming", async () => {
  const renderSole = vi.fn<PullRequestPreviews["renderSole"]>(({ paused, fallback }) => (
    <div data-testid="pr-sole" data-paused={String(paused)}>
      {fallback}
    </div>
  ));
  const renderList = vi.fn(() => null);
  const codeView = await renderMarkdown("`https://github.com/acme/app/pull/103`", {
    renderSole,
    renderList,
  });
  expect(renderSole).not.toHaveBeenCalled();
  expect(renderList).not.toHaveBeenCalled();
  await codeView.cleanup();

  const streamView = await renderMarkdown(
    "https://github.com/acme/app/pull/104",
    { renderSole, renderList },
    true,
  );
  expect(
    streamView.container.querySelector("[data-testid='pr-sole']")?.getAttribute("data-paused"),
  ).toBe("true");
  expect(streamView.container.querySelector("p a")?.getAttribute("href")).toBe(
    "https://github.com/acme/app/pull/104",
  );
  await streamView.cleanup();
});

it("preserves custom link text and delegates card list with original validated href", async () => {
  const renderSole = vi.fn(() => null);
  const renderList = vi.fn<PullRequestPreviews["renderList"]>(({ entries }) => (
    <div data-testid="pr-card" data-href={entries[0]?.href} />
  ));
  const view = await renderMarkdown(
    "[Do not merge this PR](https://github.com/acme/app/pull/105#discussion_r9)",
    { renderSole, renderList },
  );

  expect(renderSole).not.toHaveBeenCalled();
  expect(view.container.querySelector("p a")?.textContent).toBe("Do not merge this PR");
  expect(view.container.querySelector("[data-testid='pr-card']")?.getAttribute("data-href")).toBe(
    "https://github.com/acme/app/pull/105#discussion_r9",
  );
  await view.cleanup();
});
