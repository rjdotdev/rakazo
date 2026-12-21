// @vitest-environment jsdom

import { ChatMarkdown } from "@rakazo/chat-ui/web";
import type { PullRequestPreview, PullRequestPreviewAnswer } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const rpcMock = vi.hoisted(() => ({
  me: vi.fn(async () => null),
  trustedLinkSites: { list: vi.fn(async () => ["github.com"]), trust: vi.fn(), remove: vi.fn() },
}));
vi.mock("../../../lib/query/rpc", () => ({
  rpc: rpcMock,
  rpcForSpace: () => rpcMock,
  createSpaceRpc: () => rpcMock,
  selectedSpaceId: () => null,
}));

import { MarkdownLinkPrompt } from "../../../components/messages/markdown-link-prompt";
import { QueryUserProvider } from "../../../lib/query/query";
import { spaceChanged } from "../../../lib/query/space-changes";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import {
  PullRequestCardList,
  SolePullRequestMessage,
  TranscriptPullRequestProvider,
} from "./pull-request-message";

function makePreview(
  number: number,
  status: PullRequestPreview["status"] = "open",
): PullRequestPreview {
  return {
    provider: "github",
    url: `https://github.com/acme/app/pull/${number}`,
    repository: "acme/app",
    number,
    title: `PR ${number}`,
    status,
    author: "octocat",
    headBranch: "feat/cards",
    baseBranch: "main",
    additions: 10,
    deletions: 2,
  };
}

function makeRpc(
  pullRequest: (
    input: { url: string },
    options?: { signal?: AbortSignal },
  ) => Promise<PullRequestPreviewAnswer>,
) {
  return { links: { pullRequest } } as unknown as Parameters<
    typeof TranscriptPullRequestProvider
  >[0]["rpc"];
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  rpcMock.trustedLinkSites.list.mockResolvedValue(["github.com"]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(node: React.ReactNode, client = new QueryClient()) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (next: React.ReactNode) => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <QueryUserProvider value="u1">
            <SpaceRpcProvider spaceId="s1">
              <MarkdownLinkPrompt>{next}</MarkdownLinkPrompt>
            </SpaceRpcProvider>
          </QueryUserProvider>
        </QueryClientProvider>,
      );
    });
  };
  await render(node);
  return {
    container,
    client,
    render,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

it("shares one canonical lookup across distinct deep-link fragments while preserving each href and opener", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const load = vi.fn<
    (
      input: { url: string },
      options?: { signal?: AbortSignal },
    ) => Promise<PullRequestPreviewAnswer>
  >(async () => ({ preview: makePreview(7) }));
  const rpc = makeRpc(load);
  const href1 = "https://github.com/acme/app/pull/7?diff=unified#discussion_r1";
  const href2 = "https://github.com/acme/app/pull/7#discussion_r2";
  const view = await mount(
    <TranscriptPullRequestProvider rpc={rpc} meId="u1">
      <SolePullRequestMessage
        href={href1}
        side="end"
        hoverActions={null}
        fallback={<span data-testid="f1">f1</span>}
      />
      <SolePullRequestMessage
        href={href2}
        side="start"
        hoverActions={null}
        fallback={<span data-testid="f2">f2</span>}
      />
    </TranscriptPullRequestProvider>,
  );

  await vi.waitFor(() => {
    expect(view.container.querySelectorAll("[data-testid='pull-request-card']")).toHaveLength(2);
  });
  expect(load).toHaveBeenCalledTimes(1);
  expect(load.mock.calls[0]?.[0]).toEqual({ url: "https://github.com/acme/app/pull/7" });

  const anchors = [...view.container.querySelectorAll("a")];
  expect(anchors.map((a) => a.getAttribute("href"))).toEqual([href1, href2]);
  await act(async () => anchors[0]?.click());
  await act(async () => anchors[1]?.click());
  expect(open).toHaveBeenNthCalledWith(1, href1, "_blank", "noopener,noreferrer");
  expect(open).toHaveBeenNthCalledWith(2, href2, "_blank", "noopener,noreferrer");
  await view.cleanup();
});

it("discards stale in-flight completions on focus invalidation without extra requests or overwrites", async () => {
  const first = deferred<PullRequestPreviewAnswer>();
  const second = deferred<PullRequestPreviewAnswer>();
  const signals: AbortSignal[] = [];
  const load = vi.fn((_input: { url: string }, options?: { signal?: AbortSignal }) => {
    if (options?.signal) signals.push(options.signal);
    return load.mock.calls.length === 1 ? first.promise : second.promise;
  });
  const rpc = makeRpc(load);
  const href = "https://github.com/acme/app/pull/42";
  const view = await mount(
    <TranscriptPullRequestProvider rpc={rpc} meId="u1">
      <SolePullRequestMessage
        href={href}
        side="start"
        hoverActions={null}
        fallback={<span data-testid="fb">fallback</span>}
      />
    </TranscriptPullRequestProvider>,
  );

  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(signals[0]?.aborted).toBe(true);
  expect(signals[1]?.aborted).toBe(false);

  await act(async () => {
    first.resolve({ preview: makePreview(42, "merged") });
    await Promise.resolve();
  });
  expect(load).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector("[data-testid='fb']")).not.toBeNull();

  await act(async () => {
    second.resolve({ preview: makePreview(42, "open") });
  });
  await vi.waitFor(() => {
    expect(
      view.container.querySelector("[data-testid='pull-request-card']")?.textContent,
    ).toContain("open");
  });
  expect(load).toHaveBeenCalledTimes(2);
  await view.cleanup();
});

it("skips a stale rejected response after repeat focus without overwriting the active request", async () => {
  const first = deferred<PullRequestPreviewAnswer>();
  const second = deferred<PullRequestPreviewAnswer>();
  const load = vi.fn(() => (load.mock.calls.length === 1 ? first.promise : second.promise));
  const view = await mount(
    <TranscriptPullRequestProvider rpc={makeRpc(load)} meId="u1">
      <SolePullRequestMessage
        href="https://github.com/acme/app/pull/43"
        side="start"
        hoverActions={null}
        fallback={<span>fb</span>}
      />
    </TranscriptPullRequestProvider>,
  );

  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
  await act(async () => window.dispatchEvent(new Event("focus")));
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));

  await act(async () => {
    first.reject(new Error("stale failure"));
    await Promise.resolve();
  });
  expect(load).toHaveBeenCalledTimes(2);

  await act(async () => {
    second.resolve({ preview: makePreview(43, "open") });
  });
  await vi.waitFor(() => {
    expect(
      view.container.querySelector("[data-testid='pull-request-card']")?.textContent,
    ).toContain("PR 43");
  });
  expect(load).toHaveBeenCalledTimes(2);
  await view.cleanup();
});

it("respects server cooldown on a fast 429 and recovers once without polling, while still allowing integration changes", async () => {
  vi.useFakeTimers();
  const load = vi
    .fn()
    .mockResolvedValueOnce({ preview: null, retry: true, retryAfterMs: 30_000 })
    .mockResolvedValueOnce({ preview: makePreview(50, "open") });
  const view = await mount(
    <TranscriptPullRequestProvider rpc={makeRpc(load)} meId="u1">
      <SolePullRequestMessage
        href="https://github.com/acme/app/pull/50"
        side="start"
        hoverActions={null}
        fallback={<span data-testid="fb">fb</span>}
      />
    </TranscriptPullRequestProvider>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(load).toHaveBeenCalledTimes(1);
  expect(view.container.querySelector("[data-testid='fb']")).not.toBeNull();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(load).toHaveBeenCalledTimes(1);

  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await Promise.resolve();
  });
  expect(load).toHaveBeenCalledTimes(1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(20_000);
  });
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(view.container.querySelector("[data-testid='pull-request-card']")?.textContent).toContain(
    "PR 50",
  );

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(load).toHaveBeenCalledTimes(2);
  await view.cleanup();
});

it("allows an integration change to break out of an anonymous cooldown and re-read immediately", async () => {
  vi.useFakeTimers();
  const load = vi
    .fn()
    .mockResolvedValueOnce({ preview: null, retry: true, retryAfterMs: 30_000 })
    .mockResolvedValueOnce({ preview: makePreview(51, "open") });
  const view = await mount(
    <TranscriptPullRequestProvider rpc={makeRpc(load)} meId="u1">
      <SolePullRequestMessage
        href="https://github.com/acme/app/pull/51"
        side="start"
        hoverActions={null}
        fallback={<span>fb</span>}
      />
    </TranscriptPullRequestProvider>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(load).toHaveBeenCalledTimes(1);

  await act(async () => {
    await spaceChanged("integrations", view.client);
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(load).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector("[data-testid='pull-request-card']")?.textContent).toContain(
    "PR 51",
  );
  await view.cleanup();
});

it("retries a short-lived busy response once at 10s and stops without polling", async () => {
  vi.useFakeTimers();
  const load = vi.fn().mockResolvedValue({ preview: null, retry: true });
  const view = await mount(
    <TranscriptPullRequestProvider rpc={makeRpc(load)} meId="u1">
      <SolePullRequestMessage
        href="https://github.com/acme/app/pull/52"
        side="start"
        hoverActions={null}
        fallback={<span data-testid="fb">fb</span>}
      />
    </TranscriptPullRequestProvider>,
  );

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(load).toHaveBeenCalledTimes(1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.resolve();
  });
  expect(load).toHaveBeenCalledTimes(2);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(load).toHaveBeenCalledTimes(2);
  expect(view.container.querySelector("[data-testid='fb']")).not.toBeNull();
  await view.cleanup();
});

it("gates even warm-cache previews while streaming and renders immediately when finished", async () => {
  const load = vi.fn(async () => ({ preview: makePreview(60) }));
  const rpc = makeRpc(load);
  const href = "https://github.com/acme/app/pull/60";
  const view = await mount(
    <TranscriptPullRequestProvider rpc={rpc} meId="u1">
      <ChatMarkdown streaming={false}>{href}</ChatMarkdown>
    </TranscriptPullRequestProvider>,
  );
  await vi.waitFor(() => {
    expect(view.container.querySelector("[data-testid='pull-request-card']")).not.toBeNull();
  });
  expect(load).toHaveBeenCalledTimes(1);

  await view.render(
    <TranscriptPullRequestProvider rpc={rpc} meId="u1">
      <ChatMarkdown streaming>{href}</ChatMarkdown>
    </TranscriptPullRequestProvider>,
  );
  expect(view.container.querySelector("[data-testid='pull-request-card']")).toBeNull();
  expect(view.container.querySelector("p a")?.getAttribute("href")).toBe(href);

  await view.render(
    <TranscriptPullRequestProvider rpc={rpc} meId="u1">
      <ChatMarkdown streaming={false}>{href}</ChatMarkdown>
    </TranscriptPullRequestProvider>,
  );
  expect(view.container.querySelector("[data-testid='pull-request-card']")).not.toBeNull();
  expect(load).toHaveBeenCalledTimes(1);
  await view.cleanup();
});

it("scopes cached previews by user and Space so private metadata never crosses boundaries", async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce({ preview: makePreview(70) })
    .mockResolvedValueOnce({ preview: null });
  const rpc = makeRpc(load);
  const entry = {
    href: "https://github.com/acme/app/pull/70#r1",
    canonicalUrl: "https://github.com/acme/app/pull/70",
    id: "github:github.com:acme:app:70",
  };
  const view = await mount(
    <TranscriptPullRequestProvider rpc={rpc} meId="u1">
      <PullRequestCardList entries={[entry]} />
    </TranscriptPullRequestProvider>,
  );
  await vi.waitFor(() => {
    expect(view.container.querySelector("[data-testid='pull-request-card']")).not.toBeNull();
  });
  expect(load).toHaveBeenCalledTimes(1);

  await view.render(
    <TranscriptPullRequestProvider rpc={rpc} meId="u2">
      <PullRequestCardList entries={[entry]} />
    </TranscriptPullRequestProvider>,
  );
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(view.container.querySelector("[data-testid='pull-request-card']")).toBeNull();
  await view.cleanup();
});

it("falls back to plain link for both single and list views when refetch fails after a credential change", async () => {
  const load = vi
    .fn()
    .mockResolvedValueOnce({ preview: makePreview(80) })
    .mockRejectedValue(Object.assign(new Error("unauthorized"), { status: 401 }));
  const rpc = makeRpc(load);
  const href = "https://github.com/acme/app/pull/80";
  const entry = { href, canonicalUrl: href, id: "github:github.com:acme:app:80" };
  const view = await mount(
    <TranscriptPullRequestProvider rpc={rpc} meId="u1">
      <SolePullRequestMessage
        href={href}
        side="start"
        hoverActions={null}
        fallback={<span data-testid="fb">fallback</span>}
      />
      <PullRequestCardList entries={[entry]} />
    </TranscriptPullRequestProvider>,
  );

  await vi.waitFor(() => {
    expect(view.container.querySelectorAll("[data-testid='pull-request-card']")).toHaveLength(2);
  });
  expect(load).toHaveBeenCalledTimes(1);

  await act(async () => {
    await spaceChanged("integrations", view.client);
  });
  await vi.waitFor(() => {
    expect(view.container.querySelectorAll("[data-testid='pull-request-card']")).toHaveLength(0);
  });
  expect(view.container.querySelector("[data-testid='fb']")).not.toBeNull();
  expect(load).toHaveBeenCalledTimes(2);
  await view.cleanup();
});
