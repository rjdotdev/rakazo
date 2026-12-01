import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("paints a quoted passage in the chat's own colour, never the focus-ring blue", () => {
  const css = readFileSync(fileURLToPath(new URL("../../styles.css", import.meta.url)), "utf8");
  const rules = css.slice(css.indexOf("@property --rk-quote-flash"));
  expect(rules).toContain("var(--chat-user)");
  // On my own bubble, which is that colour, the passage takes a deeper shade of it.
  expect(rules).toContain('[data-quote-surface="accent"]');
  expect(rules).not.toContain("var(--ring)");
});
