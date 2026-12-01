// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { quoteCardsVertical } from "./quote-layout-experiment";

describe("quoteCardsVertical", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.unstubAllEnvs();
  });

  it("keeps the row unless the page asks for the stack", () => {
    expect(quoteCardsVertical()).toBe(false);
  });

  it("keeps the stack after the page moves on without the query", () => {
    window.history.replaceState(null, "", "/?quoteLayout=vertical");
    expect(quoteCardsVertical()).toBe(true);
    window.history.replaceState(null, "", "/chat");
    expect(quoteCardsVertical()).toBe(true);
  });

  it("never stacks in a production build", () => {
    vi.stubEnv("DEV", false);
    window.history.replaceState(null, "", "/?quoteLayout=vertical");
    expect(quoteCardsVertical()).toBe(false);
  });
});
