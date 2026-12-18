// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { Page } from "./layout.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("gives the reader's theme back when a newer version stops asking for dark", async () => {
  const html = document.documentElement;
  html.dataset.theme = "light";
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Page title="A" look="dark" />));
  expect(html.dataset.theme).toBe("dark");
  await act(async () => root.render(<Page title="A" />));
  expect(html.dataset.theme).toBe("light");
  await act(async () => root.unmount());
});
