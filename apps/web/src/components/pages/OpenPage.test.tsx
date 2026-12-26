// @vitest-environment jsdom
import type { PageDetail } from "@rakazo/contracts";
import { deferred } from "@rakazo/core/test-async";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPageSession, PagesProvider } from "../../lib/pages/pages";
import { queryClient, spaceQueries } from "../../lib/query/query";
import type { PageView } from "./PageView";
import { PageViewHost } from "./PageViewHost";

const server = vi.hoisted(() => ({
  get: (_input: { marks?: boolean }): Promise<unknown> => Promise.reject(new Error("offline")),
}));
vi.mock("../../lib/query/rpc", () => {
  const pages = { get: (input: { marks?: boolean }) => server.get(input) };
  const never = (): object =>
    new Proxy(() => new Promise(() => {}), {
      get: (_target, name) => (name === "then" ? undefined : never()),
    });
  const rpc = new Proxy({ pages: { ...pages, list: never(), chatPins: never() } } as object, {
    get: (target, name) => Reflect.get(target, name) ?? never(),
  });
  return { createSpaceRpc: () => rpc, rpcForSpace: () => rpc, selectedSpaceId: () => null };
});
vi.mock("../../lib/query/space-rpc", () => ({
  useSpaceRpc: () => ({ pages: {} }),
  useBoundSpaceId: () => null,
}));
let view: ComponentProps<typeof PageView>;
const drawn: string[] = [];
vi.mock("./PageView", () => ({
  PageView: (props: ComponentProps<typeof PageView>) => {
    view = props;
    if (props.document && drawn.at(-1) !== props.document) drawn.push(props.document);
    return null;
  },
}));

const plan = {
  id: "p1",
  title: "Plan",
  code: "stored-code",
  images: {},
  version: 1,
  currentVersion: 1,
  abilities: [],
  owner: { name: "", image: null },
  visibility: "private",
  botId: "bot-1",
  groupId: null,
} as unknown as PageDetail;
const marked = (version = 1): PageDetail => ({
  ...plan,
  version,
  code: `marked-code-${version}`,
  marks: [{ start: 0, end: 10, hash: "aaaaaaaa", name: "Text" }],
});
const refusal = (status: number, code: string) => Object.assign(new Error(code), { status, code });

const pages = spaceQueries(null, null).pages;
let root: Root;
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));

/** Opens the page from its card in the chat, which has read the stored code. */
async function openFromCard() {
  queryClient.setQueryData(pages.get.queryKey({ input: { pageId: "p1" } }), plan);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/app/bot-1?page=p1"]}>
          <PagesProvider value={{ open: () => {}, session: createPageSession() }}>
            <PageViewHost />
          </PagesProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await vi.dynamicImportSettled();
  });
  await settle();
}
const readAgain = async () => {
  await act(() => queryClient.refetchQueries({ queryKey: pages.get.key() }));
  await settle();
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", async () => new Response("runtime"));
  drawn.length = 0;
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("draws a page opened from its card once, with the places to comment on", async () => {
  const reply = deferred<PageDetail>();
  server.get = () => reply.promise;
  await openFromCard();
  expect(view.title).toBe("Plan");
  expect(drawn).toEqual([]);
  await act(async () => reply.resolve(marked()));
  await settle();
  expect(drawn).toHaveLength(1);
  expect(drawn[0]).toContain("marked-code-1");

  server.get = async () => marked(2);
  await readAgain();
  expect(drawn).toHaveLength(2);
  expect(drawn[1]).toContain("marked-code-2");
});

it("draws what the card has read when the server cannot be reached, and leaves it on screen", async () => {
  server.get = async () => {
    throw new Error("offline");
  };
  await openFromCard();
  expect(view.notice).toBeNull();
  expect(drawn).toHaveLength(1);
  expect(drawn[0]).toContain("stored-code");
  // The same version read later would only start the page over.
  server.get = async () => marked();
  await readAgain();
  expect(drawn).toHaveLength(1);
});

it("opens a page of a server from before comments, which refuses the question", async () => {
  server.get = async ({ marks }) => {
    if (marks) throw refusal(400, "BAD_REQUEST");
    return plan;
  };
  await openFromCard();
  expect(view.notice).toBeNull();
  expect(drawn).toHaveLength(1);
  expect(drawn[0]).toContain("stored-code");
});

it("says that a page is gone instead of drawing the card's copy", async () => {
  server.get = async () => {
    throw refusal(404, "NOT_FOUND");
  };
  await openFromCard();
  expect(view.notice).not.toBeNull();
  expect(drawn).toEqual([]);
});
