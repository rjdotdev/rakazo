// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageVersionHistory } from "./PageVersionHistory";

vi.mock("../../lib/query/query", () => ({
  useSpaceQueries: () => ({
    pages: {
      versions: {
        infiniteOptions: () => ({
          queryKey: ["pages", "versions"],
          queryFn: async () => ({
            items: [{ version: 2, title: "Golf day", createdAt: "2026-12-22T09:41:00.000Z" }],
            nextCursor: null,
          }),
          initialPageParam: null,
          getNextPageParam: () => null,
        }),
      },
    },
  }),
}));

describe("PageVersionHistory", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("lists each earlier version by time and title, and opens the chosen one", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const onSelect = vi.fn();
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <PageVersionHistory pageId="page-1" onSelect={onSelect} />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[aria-label="Version history"]')!.click();
      await flush();
    });
    const row = [...document.querySelectorAll("li button")][0] as HTMLButtonElement;
    expect(row.textContent).toContain("Golf day");
    expect(row.textContent).toContain("Dec 22, 2026");
    await act(async () => row.click());
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(2);
    await act(async () => root.unmount());
  });
});
