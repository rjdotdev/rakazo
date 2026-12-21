// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PullRequestPreviews } from "./markdown.web";
import { ChatMarkdown, PullRequestPreviewsContext } from "./markdown.web";

afterEach(() => vi.restoreAllMocks());

async function renderMarkdown(markdown: string, streaming = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const renderSole = vi.fn<PullRequestPreviews["renderSole"]>(({ href, paused, fallback }) => (
    <div data-testid="pr-sole" data-href={href} data-paused={String(paused)}>
      {fallback}
    </div>
  ));
  const renderList = vi.fn<PullRequestPreviews["renderList"]>(({ entries, paused }) => (
    <div
      data-testid="pr-list"
      data-paused={String(paused)}
      data-href={entries[0]?.href}
      data-canonical={entries[0]?.canonicalUrl}
    />
  ));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <PullRequestPreviewsContext.Provider value={{ renderSole, renderList }}>
        <ChatMarkdown streaming={streaming}>{markdown}</ChatMarkdown>
      </PullRequestPreviewsContext.Provider>,
    );
  });
  return {
    container,
    renderSole,
    renderList,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it.each([
  [
    "sole bare URL",
    "https://github.com/acme/app/pull/101?diff=unified#discussion_r1",
    false,
    "sole",
    "https://github.com/acme/app/pull/101?diff=unified#discussion_r1",
    "",
  ],
  [
    "inline link keeps prose",
    "Review https://github.com/acme/app/pull/102#discussion_r2 soon.",
    false,
    "list",
    "https://github.com/acme/app/pull/102#discussion_r2",
    "https://github.com/acme/app/pull/102",
  ],
  [
    "custom label stays inline",
    "[Do not merge this PR](https://github.com/acme/app/pull/105#discussion_r9)",
    false,
    "list",
    "https://github.com/acme/app/pull/105#discussion_r9",
    "https://github.com/acme/app/pull/105",
  ],
  [
    "streaming pauses sole",
    "https://github.com/acme/app/pull/104",
    true,
    "sole",
    "https://github.com/acme/app/pull/104",
    "",
  ],
  ["inline code skipped", "`https://github.com/acme/app/pull/103`", false, "none", "", ""],
])("markdown PR links: %s", async (_name, md, streaming, kind, href, canonical) => {
  const view = await renderMarkdown(md, streaming);
  const sole = view.container.querySelector("[data-testid='pr-sole']");
  const list = view.container.querySelector("[data-testid='pr-list']");
  if (kind === "sole") {
    expect(sole?.getAttribute("data-href")).toBe(href);
    expect(sole?.getAttribute("data-paused")).toBe(String(streaming));
    expect(view.renderList).not.toHaveBeenCalled();
  } else if (kind === "list") {
    expect(view.renderSole).not.toHaveBeenCalled();
    expect(list?.getAttribute("data-href")).toBe(href);
    expect(list?.getAttribute("data-canonical")).toBe(canonical);
    expect(view.container.querySelector("p")?.textContent).toBeTruthy();
    if (md.startsWith("[Do not merge"))
      expect(view.container.querySelector("p a")?.textContent).toBe("Do not merge this PR");
  } else {
    expect(view.renderSole).not.toHaveBeenCalled();
    expect(view.renderList).not.toHaveBeenCalled();
  }
  await view.cleanup();
});
