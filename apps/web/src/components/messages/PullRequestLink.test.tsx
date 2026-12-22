// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { spaceQueries } from "../../lib/query/query";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { PullRequestLink } from "./PullRequestLink";

const URL_42 = "https://github.com/acme/app/pull/42#discussion";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("replaces only a lone readable link with its card, which keeps the deep link", async () => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createQueryRoot(container);
  root.queryClient.setQueryData(
    spaceQueries(null, null).links.pullRequest.queryKey({ input: { url: URL_42 } }),
    {
      repository: "acme/app",
      number: 42,
      title: "Add cards",
      state: "open",
      author: "octocat",
      headBranch: "feat",
      baseBranch: "main",
      additions: 5,
      deletions: 1,
    },
  );
  await act(async () =>
    root.render(<PullRequestLink text={`see ${URL_42}`}>plain</PullRequestLink>),
  );
  expect(container.textContent).toBe("plain");
  await act(async () => root.render(<PullRequestLink text={`${URL_42}\n`}>plain</PullRequestLink>));
  expect(container.textContent).toContain("Add cards");
  expect(container.querySelector("a")?.getAttribute("href")).toBe(URL_42);
  act(() => root.unmount());
});
