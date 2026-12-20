// @vitest-environment jsdom

import type { PullRequestPreview } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PullRequestPreviews } from "./markdown.web";
import {
  ChatMarkdown,
  invalidatePullRequestPreviews,
  PullRequestPreviewsContext,
} from "./markdown.web";

afterEach(() => {
  vi.restoreAllMocks();
});

function makePreview(number: number): PullRequestPreview {
  return {
    provider: "github",
    url: `https://github.com/acme/app/pull/${number}`,
    repository: "acme/app",
    number,
    title: `Ship feature ${number}`,
    status: "open",
    author: "dev",
    headBranch: "feat",
    baseBranch: "main",
    additions: 10,
    deletions: 2,
  };
}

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

it("replaces a sole PR link paragraph with a card once loaded and falls back while unavailable", async () => {
  const pending = deferred<{ preview: PullRequestPreview | null }>();
  const load = vi.fn(() => pending.promise);
  const view = await renderMarkdown("https://github.com/acme/app/pull/101", {
    endpoint: "u1:s1",
    load,
    renderCard: (preview) => <div data-testid="pr-card">{preview.title}</div>,
  });

  expect(view.container.querySelector("p a")?.getAttribute("href")).toBe(
    "https://github.com/acme/app/pull/101",
  );
  expect(view.container.querySelector("[data-testid='pr-card']")).toBeNull();

  await act(async () => {
    pending.resolve({ preview: makePreview(101) });
  });
  expect(view.container.querySelector("p")).toBeNull();
  expect(view.container.querySelector("[data-testid='pr-card']")?.textContent).toBe(
    "Ship feature 101",
  );
  await view.cleanup();
});

it("keeps prose paragraph and renders PR card below when link is inline", async () => {
  const load = vi.fn(async () => ({ preview: makePreview(102) }));
  const view = await renderMarkdown("Please review https://github.com/acme/app/pull/102 soon.", {
    endpoint: "u1:s2",
    load,
    renderCard: (preview) => <div data-testid="pr-card">{preview.title}</div>,
  });

  await vi.waitFor(() => {
    expect(view.container.querySelector("[data-testid='pr-card']")).not.toBeNull();
  });
  expect(view.container.querySelector("p")?.textContent).toContain("Please review");
  expect(view.container.querySelector("[data-testid='pr-card']")?.textContent).toBe(
    "Ship feature 102",
  );
  await view.cleanup();
});

it("skips PR URLs inside inline code and pauses lookups while streaming", async () => {
  const load = vi.fn(async () => ({ preview: makePreview(103) }));
  const codeView = await renderMarkdown("`https://github.com/acme/app/pull/103`", {
    endpoint: "u1:s3",
    load,
    renderCard: (preview) => <div data-testid="pr-card">{preview.title}</div>,
  });
  expect(load).not.toHaveBeenCalled();
  await codeView.cleanup();

  const streamView = await renderMarkdown(
    "https://github.com/acme/app/pull/104",
    {
      endpoint: "u1:s4",
      load,
      renderCard: (preview) => <div data-testid="pr-card">{preview.title}</div>,
    },
    true,
  );
  expect(load).not.toHaveBeenCalled();
  await streamView.cleanup();
});

it("preserves custom link text and renders the PR card below it", async () => {
  const load = vi.fn(async () => ({ preview: makePreview(105) }));
  const view = await renderMarkdown(
    "[Do not merge this PR](https://github.com/acme/app/pull/105)",
    {
      endpoint: "u1:s5",
      load,
      renderCard: (preview) => <div data-testid="pr-card">{preview.title}</div>,
    },
  );

  await vi.waitFor(() => {
    expect(view.container.querySelector("[data-testid='pr-card']")).not.toBeNull();
  });
  expect(view.container.querySelector("p a")?.textContent).toBe("Do not merge this PR");
  expect(view.container.querySelector("[data-testid='pr-card']")?.textContent).toBe(
    "Ship feature 105",
  );
  await view.cleanup();
});

it("expires cached client previews after TTL and re-reads on invalidation", async () => {
  let now = 1_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  let state: PullRequestPreview["status"] = "open";
  const load = vi.fn(async () => ({
    preview: { ...makePreview(106), status: state },
  }));
  const source: PullRequestPreviews = {
    endpoint: "u1:s6",
    load,
    renderCard: (preview) => <div data-testid="pr-status">{preview.status}</div>,
  };

  const view = await renderMarkdown("https://github.com/acme/app/pull/106", source);
  await vi.waitFor(() => {
    expect(view.container.querySelector("[data-testid='pr-status']")?.textContent).toBe("open");
  });
  expect(load).toHaveBeenCalledTimes(1);

  state = "merged";
  await act(async () => {
    invalidatePullRequestPreviews();
  });
  await vi.waitFor(() => {
    expect(view.container.querySelector("[data-testid='pr-status']")?.textContent).toBe("merged");
  });
  expect(load).toHaveBeenCalledTimes(2);
  await view.cleanup();

  state = "closed";
  now += 5 * 60 * 1000 + 1;
  const reopened = await renderMarkdown("https://github.com/acme/app/pull/106", source);
  await vi.waitFor(() => {
    expect(reopened.container.querySelector("[data-testid='pr-status']")?.textContent).toBe(
      "closed",
    );
  });
  expect(load).toHaveBeenCalledTimes(3);
  await reopened.cleanup();
});
