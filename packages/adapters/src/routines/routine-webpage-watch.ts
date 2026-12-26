import type { RoutineWatchState } from "@rakazo/contracts";
import { WATCH_PAGE_TEXT_MAX } from "@rakazo/contracts";
import { flatProductText } from "@rakazo/core";
import type { SafeWebFetchOptions } from "../web/web-ssrf.js";
import { decodeWebText } from "../web/web-ssrf.js";
import { fetchWatchedPage } from "./routine-page-fetch.js";
import { webpageDetail } from "./routine-watch.prompt.js";
import { RoutineWatchError } from "./routine-watch-errors.js";
import { compareReading, sha256 } from "./routine-watch-reading.js";

/** Elements a reader never sees on the page, or sees only when a browser cannot show the page. */
const UNSEEN_TAGS = new Set("iframe noembed noframes noscript script style svg title".split(" "));
/** Elements that continue the line they are in; any other starts a new one. */
const INLINE_TAGS = new Set(
  "a abbr b bdi bdo cite code data del dfn em font i img ins kbd label mark q s samp small span strong sub sup time tt u var wbr".split(
    " ",
  ),
);
/** Cells stay on their row's line. */
const CELL_TAGS = new Set(["td", "th"]);
/**
 * More elements than 2 MB of real markup holds. HTML repeats unclosed formatting in every later
 * paragraph, so a small hostile page could otherwise fill the memory.
 */
const MAX_ELEMENTS = 500_000;

/** A page's visible text, one block per line with its whitespace collapsed, read as browsers do. */
export async function pageTextLines(html: string): Promise<string[]> {
  const { defaultTreeAdapter, parseFragment } = await import("parse5");
  let elements = 0;
  const page = parseFragment(html, {
    treeAdapter: {
      ...defaultTreeAdapter,
      createElement(name, namespace, attributes) {
        elements += 1;
        if (elements > MAX_ELEMENTS)
          throw new RoutineWatchError("The web page's markup is too complex to check.");
        return defaultTreeAdapter.createElement(name, namespace, attributes);
      },
    },
  });
  let text = "";
  // A list of open elements instead of recursion, which a deeply nested page would overflow.
  const open = [{ nodes: page.childNodes, next: 0, seen: true, preformatted: false, gap: "" }];
  while (open.length) {
    const parent = open.at(-1)!;
    const node = parent.nodes[parent.next];
    parent.next += 1;
    if (!node) {
      text += parent.gap;
      open.pop();
    } else if ("value" in node) {
      if (parent.seen) text += parent.preformatted ? node.value : node.value.replace(/\s+/g, " ");
    } else if ("tagName" in node && !UNSEEN_TAGS.has(node.tagName)) {
      const { tagName, attrs } = node;
      let nodes = node.childNodes;
      if ("content" in node) {
        const mode = attrs.find((attr) => attr.name === "shadowrootmode")?.value.toLowerCase();
        if (mode !== "open" && mode !== "closed") continue;
        nodes = node.content.childNodes;
      }
      const gap = CELL_TAGS.has(tagName) ? " " : INLINE_TAGS.has(tagName) ? "" : "\n";
      text += gap;
      const { displayed, visibility } = ownVisibility(attrs);
      if (displayed)
        open.push({
          nodes,
          next: 0,
          seen: visibility ? visibility === "visible" : parent.seen,
          preformatted: parent.preformatted || tagName === "pre",
          gap,
        });
    }
  }
  return textLines(text);
}

/** What an element's own attributes say about showing it; a stylesheet's rules are not read. */
function ownVisibility(attributes: { name: string; value: string }[]) {
  const attribute = (name: string) => attributes.find((given) => given.name === name)?.value;
  const style = attribute("style")?.toLowerCase().replace(/\s+/g, "") ?? "";
  // The last value of a property counts, unless only an earlier one is !important.
  const values = new Map<string, string>();
  for (const rule of style.split(";")) {
    const [property = "", value = ""] = rule.split(":");
    if (value.endsWith("!important") || !values.get(property)?.endsWith("!important"))
      values.set(property, value);
  }
  const display = values.get("display");
  const hidden = attribute("hidden")?.toLowerCase();
  const visibility = values.get("visibility")?.replace("!important", "");
  return {
    // A display value of its own also overrides the hidden attribute.
    displayed: display
      ? !display.startsWith("none")
      : hidden === undefined || hidden === "until-found",
    // Any other value leaves the element as visible as the one around it.
    visibility: visibility === "visible" || visibility === "hidden" ? visibility : undefined,
  };
}

const textLines = (text: string) => text.split("\n").flatMap((line) => flatProductText(line) ?? []);

/** Reads a public web page and compares its visible text with the last check's. */
export async function checkWebpage(
  http: Pick<SafeWebFetchOptions, "fetch" | "resolveHostname"> | undefined,
  watch: { url?: string },
  previous: RoutineWatchState | null,
  now: Date,
  routineId: string,
): Promise<{ changed: boolean; state: RoutineWatchState }> {
  const { body, contentType } = await fetchWatchedPage(http, watch.url!, routineId, {
    name: "web page",
    failureEvent: "routine.webpage_check_failed",
    accept: "text/html,application/xhtml+xml,text/plain;q=0.8",
    // Where a cut falls moves with the markup before it, which would read as a change.
    truncate: false,
  });
  const type = contentType?.trim().toLowerCase() ?? "text/html";
  if (!type.startsWith("text/") && !type.startsWith("application/xhtml+xml"))
    throw new RoutineWatchError("The address is not a web page.");
  const decoded = decodeWebText(body, contentType);
  const lines = type.startsWith("text/plain") ? textLines(decoded) : await pageTextLines(decoded);
  if (!lines.length)
    throw new RoutineWatchError(
      "The web page has no text to compare. It may only load in a browser.",
    );
  const text = lines.join("\n");
  const pageText = keptText(text);
  const { changed, state } = compareReading(
    previous,
    { fingerprint: sha256(text), detail: null },
    now,
  );
  const detail = changed && previous ? describeChange(previous, lines, pageText) : state.detail;
  return { changed, state: { ...state, detail, pageText } };
}

/** What a page check last read, which a failed check carries over so the next can compare. */
export function keptPageReading(
  state: RoutineWatchState | null,
): Pick<RoutineWatchState, "restock" | "pageText"> {
  return {
    ...(state?.restock ? { restock: state.restock } : {}),
    ...(state?.pageText ? { pageText: state.pageText } : {}),
  };
}

/** The whole lines at the start of a page's text that a check keeps. */
function keptText(text: string): string {
  if (text.length <= WATCH_PAGE_TEXT_MAX) return text;
  return text.slice(0, Math.max(0, text.lastIndexOf("\n", WATCH_PAGE_TEXT_MAX)));
}

function describeChange(previous: RoutineWatchState, lines: string[], pageText: string): string {
  const kept = previous.pageText ?? "";
  const before = kept.split("\n");
  // The fingerprint covers the whole text, so it matches only when all of it was kept.
  const partial = sha256(kept) !== previous.fingerprint;
  let after = lines;
  if (partial) {
    // Text past the last line both checks kept may be old text that moved up, not new.
    const known = new Set(before);
    after = pageText.split("\n");
    after = after.slice(0, after.findLastIndex((line) => known.has(line)) + 1);
  }
  return webpageDetail(missingFrom(before, after), missingFrom(lines, before), partial);
}

/** The lines of `lines` that `other` lacks, counting repeats. */
function missingFrom(other: string[], lines: string[]): string[] {
  const left = new Map<string, number>();
  for (const line of other) left.set(line, (left.get(line) ?? 0) + 1);
  return lines.filter((line) => {
    const count = left.get(line) ?? 0;
    if (count) left.set(line, count - 1);
    return line && !count;
  });
}
