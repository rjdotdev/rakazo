// @vitest-environment jsdom

import type { PullRequestPreview } from "@rakazo/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const rpcMock = vi.hoisted(() => ({
  me: vi.fn(async () => null),
  trustedLinkSites: { list: vi.fn(), trust: vi.fn(), remove: vi.fn() },
}));
vi.mock("../../lib/query/rpc", () => ({
  rpc: rpcMock,
  rpcForSpace: () => rpcMock,
  createSpaceRpc: () => rpcMock,
  selectedSpaceId: () => null,
}));

import { QueryUserProvider } from "../../lib/query/query";
import { MarkdownLinkPrompt } from "./markdown-link-prompt";
import { PullRequestCard } from "./PullRequestCard";

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const basePreview: PullRequestPreview = {
  provider: "github",
  url: "https://github.com/acme/app/pull/42",
  repository: "acme/app",
  number: 42,
  title: "Add PR link cards in chat",
  status: "open",
  author: "octocat",
  headBranch: "feat/pr-cards",
  baseBranch: "main",
  additions: 120,
  deletions: 18,
};

async function renderCard(preview: PullRequestPreview = basePreview, href?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value="user-1">
          <MarkdownLinkPrompt>
            <PullRequestCard preview={preview} href={href} />
          </MarkdownLinkPrompt>
        </QueryUserProvider>
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => expect(rpcMock.trustedLinkSites.list).toHaveBeenCalled());
  return {
    container,
    link: () => container.querySelector("a"),
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it.each(["open", "draft", "merged", "closed"] as const)(
  "renders %s pull request metadata fields",
  async (status) => {
    rpcMock.trustedLinkSites.list.mockResolvedValue([]);
    const view = await renderCard({ ...basePreview, status });
    const text = view.container.textContent ?? "";
    expect(text).toContain("Add PR link cards in chat");
    expect(text).toContain(status);
    expect(text).toContain("acme/app #42");
    expect(text).toContain("octocat");
    expect(text).toContain("feat/pr-cards → main");
    expect(text).toContain("+120");
    expect(text).toContain("−18");
    await view.cleanup();
  },
);

it("prompts before opening an untrusted PR link and opens trusted sites directly", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  rpcMock.trustedLinkSites.list.mockResolvedValue([]);
  const untrusted = await renderCard();
  await act(async () => untrusted.link()?.click());
  expect(open).not.toHaveBeenCalled();
  expect(document.querySelector("[role='alertdialog']")).not.toBeNull();
  const cancel = [...document.querySelectorAll<HTMLButtonElement>("[role='alertdialog'] button")];
  await act(async () => cancel.find((button) => button.textContent === "Cancel")?.click());
  await untrusted.cleanup();

  rpcMock.trustedLinkSites.list.mockResolvedValue(["github.com"]);
  const trusted = await renderCard();
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  await act(async () => trusted.link()?.click());
  expect(document.querySelector("[role='alertdialog']")).toBeNull();
  expect(open).toHaveBeenCalledWith(basePreview.url, "_blank", "noopener,noreferrer");
  await trusted.cleanup();

  const deepLink = "https://github.com/acme/app/pull/42?diff=unified#discussion_r1";
  const deep = await renderCard(basePreview, deepLink);
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(deep.link()?.getAttribute("href")).toBe(deepLink);
  await act(async () => deep.link()?.click());
  expect(open).toHaveBeenCalledWith(deepLink, "_blank", "noopener,noreferrer");
  await deep.cleanup();
});
