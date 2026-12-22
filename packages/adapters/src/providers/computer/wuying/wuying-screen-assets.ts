import { readFileSync } from "node:fs";
import { COMPUTER_SCREEN_PREFIX } from "@rakazo/contracts/content-security-policy";

const exitMatcher = readFileSync(
  new URL("../../../../../core/src/computers/computer-exit-matcher.js", import.meta.url),
  "utf8",
).replace(/^export /gm, "");

/** Browser-side adapter files served alongside the separately downloaded SDK. */
export const wuyingScreenAssets = Object.fromEntries(
  ["screen.html", "screen.js", "storage.js"].map((name) => {
    const source = readFileSync(new URL(`./wuying-screen/${name}`, import.meta.url), "utf8");
    return [
      `${COMPUTER_SCREEN_PREFIX}${name}`,
      {
        type: name.endsWith(".html") ? "text/html" : "text/javascript",
        source:
          name === "screen.js"
            ? source.replace("/* rakazo:exit-matcher */", () => exitMatcher)
            : source,
      },
    ];
  }),
);
