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

type LoadFn = (
  input: { url: string },
  options?: { signal?: AbortSignal },
) => Promise<PullRequestPreviewAnswer>;
const makePreview = (
  number: number,
  status: PullRequestPreview["status"] = "open",
): PullRequestPreview => ({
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
});
const makeRpc = (pullRequest: LoadFn) =>
  ({ links: { pullRequest } }) as unknown as Parameters<
    typeof TranscriptPullRequestProvider
  >[0]["rpc"];
const entryFor = (href: string, canonicalUrl = href) => ({
  href,
  canonicalUrl,
  id: `github:github.com:acme:app:${canonicalUrl.split("/").pop()}`,
});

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
    cards: () => container.querySelectorAll("[data-testid='pull-request-card']"),
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

const withProvider = (rpc: ReturnType<typeof makeRpc>, node: React.ReactNode, meId = "u1") => (
  <TranscriptPullRequestProvider rpc={rpc} meId={meId}>
    {node}
  </TranscriptPullRequestProvider>
);

it("shares one canonical lookup across distinct deep-link fragments and preserves each href and opener", async () => {
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  const load = vi.fn<LoadFn>(async () => ({ preview: makePreview(7) }));
  const [h1, h2] = [
    "https://github.com/acme/app/pull/7?diff=unified#discussion_r1",
    "https://github.com/acme/app/pull/7#discussion_r2",
  ];
  const view = await mount(
    withProvider(
      makeRpc(load),
      <>
        <SolePullRequestMessage
          href={h1}
          side="end"
          hoverActions={null}
          fallback={<span>f1</span>}
        />
        <SolePullRequestMessage
          href={h2}
          side="start"
          hoverActions={null}
          fallback={<span>f2</span>}
        />
      </>,
    ),
  );
  await vi.waitFor(() => expect(view.cards()).toHaveLength(2));
  expect(load).toHaveBeenCalledTimes(1);
  expect(load.mock.calls[0]?.[0]).toEqual({ url: "https://github.com/acme/app/pull/7" });
  const anchors = [...view.container.querySelectorAll("a")];
  expect(anchors.map((a) => a.getAttribute("href"))).toEqual([h1, h2]);
  await act(async () => anchors[0]?.click());
  await act(async () => anchors[1]?.click());
  expect(open).toHaveBeenNthCalledWith(1, h1, "_blank", "noopener,noreferrer");
  expect(open).toHaveBeenNthCalledWith(2, h2, "_blank", "noopener,noreferrer");
  await view.cleanup();
});

it.each(["resolve", "reject"] as const)(
  "ignores stale %s after focus invalidation without extra loads",
  async (mode) => {
    const [first, second] = [
      deferred<PullRequestPreviewAnswer>(),
      deferred<PullRequestPreviewAnswer>(),
    ];
    const signals: AbortSignal[] = [];
    const load = vi.fn<LoadFn>((_i, opts): Promise<PullRequestPreviewAnswer> => {
      if (opts?.signal) signals.push(opts.signal);
      return signals.length === 1 ? first.promise : second.promise;
    });
    const view = await mount(
      withProvider(
        makeRpc(load),
        <SolePullRequestMessage
          href="https://github.com/acme/app/pull/42"
          side="start"
          hoverActions={null}
          fallback={<span data-testid="fb">fb</span>}
        />,
      ),
    );
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await act(async () => window.dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    await act(async () => {
      mode === "resolve"
        ? first.resolve({ preview: makePreview(42, "merged") })
        : first.reject(new Error("stale"));
      await Promise.resolve();
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector("[data-testid='fb']")).not.toBeNull();
    await act(async () => second.resolve({ preview: makePreview(42, "open") }));
    await vi.waitFor(() => expect(view.cards()[0]?.textContent).toContain("open"));
    expect(load).toHaveBeenCalledTimes(2);
    await view.cleanup();
  },
);

it.each([
  [
    "fast 429 skips 10s timer and focus during cooldown, recovers once at 30s",
    { preview: null, retry: true, retryAfterMs: 30_000 },
    10_000,
    true,
    20_000,
    true,
  ],
  [
    "integration change breaks out of anonymous cooldown immediately",
    { preview: null, retry: true, retryAfterMs: 30_000 },
    0,
    false,
    0,
    true,
  ],
  [
    "busy retries once at 10s and stops without polling",
    { preview: null, retry: true },
    10_000,
    false,
    60_000,
    false,
  ],
] as const)("bounded retry: %s", async (_name, firstAnswer, step1, sendFocus, step2, recover) => {
  vi.useFakeTimers();
  const load = vi.fn<LoadFn>().mockResolvedValueOnce(firstAnswer);
  if (recover) load.mockResolvedValueOnce({ preview: makePreview(50) });
  else load.mockResolvedValue(firstAnswer);
  const view = await mount(
    withProvider(
      makeRpc(load),
      <SolePullRequestMessage
        href="https://github.com/acme/app/pull/50"
        side="start"
        hoverActions={null}
        fallback={<span data-testid="fb">fb</span>}
      />,
    ),
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(load).toHaveBeenCalledTimes(1);
  if (step1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(step1);
    });
  if (sendFocus) {
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
    });
    expect(load).toHaveBeenCalledTimes(1);
  }
  if (!step1 && !sendFocus)
    await act(async () => {
      await spaceChanged("integrations", view.client);
      await vi.advanceTimersByTimeAsync(0);
    });
  if (step2)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(step2);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1);
    });
  expect(load).toHaveBeenCalledTimes(2);
  if (recover) {
    expect(view.cards()[0]?.textContent).toContain("PR 50");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(load).toHaveBeenCalledTimes(2);
  } else expect(view.container.querySelector("[data-testid='fb']")).not.toBeNull();
  await view.cleanup();
});

it("gates warm-cache previews while streaming and isolates user scopes", async () => {
  const load = vi
    .fn<LoadFn>()
    .mockResolvedValueOnce({ preview: makePreview(60) })
    .mockResolvedValueOnce({ preview: null });
  const rpc = makeRpc(load);
  const href = "https://github.com/acme/app/pull/60";
  const view = await mount(
    withProvider(rpc, <ChatMarkdown streaming={false}>{href}</ChatMarkdown>),
  );
  await vi.waitFor(() => expect(view.cards()).toHaveLength(1));
  await view.render(withProvider(rpc, <ChatMarkdown streaming>{href}</ChatMarkdown>));
  expect(view.cards()).toHaveLength(0);
  expect(view.container.querySelector("p a")?.getAttribute("href")).toBe(href);
  await view.render(withProvider(rpc, <ChatMarkdown streaming={false}>{href}</ChatMarkdown>));
  expect(view.cards()).toHaveLength(1);
  expect(load).toHaveBeenCalledTimes(1);
  await view.render(withProvider(rpc, <PullRequestCardList entries={[entryFor(href)]} />, "u2"));
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  expect(view.cards()).toHaveLength(0);
  await view.cleanup();
});

it("hides stale preview data for both single and list views when refetch fails after a credential change", async () => {
  const load = vi
    .fn<LoadFn>()
    .mockResolvedValueOnce({ preview: makePreview(80) })
    .mockRejectedValue(Object.assign(new Error("unauthorized"), { status: 401 }));
  const href = "https://github.com/acme/app/pull/80";
  const view = await mount(
    withProvider(
      makeRpc(load),
      <>
        <SolePullRequestMessage
          href={href}
          side="start"
          hoverActions={null}
          fallback={<span data-testid="fb">fb</span>}
        />
        <PullRequestCardList entries={[entryFor(href)]} />
      </>,
    ),
  );
  await vi.waitFor(() => expect(view.cards()).toHaveLength(2));
  await act(async () => {
    await spaceChanged("integrations", view.client);
  });
  await vi.waitFor(() => expect(view.cards()).toHaveLength(0));
  expect(view.container.querySelector("[data-testid='fb']")).not.toBeNull();
  expect(load).toHaveBeenCalledTimes(2);
  await view.cleanup();
});
