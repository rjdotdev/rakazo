import { decodeHtmlEntities } from "@rakazo/contracts";
import { normalizeArticleText } from "../providers/web/keyless-http/keyless-http-web.js";

const UNSHOWN = new Set(["head", "script", "style", "template", "title"]);
const IN_HEAD = new Set("base link meta noscript script style template title".split(" "));
/** Their content is text up to their own closing tag, whatever it looks like. */
const RAW_TEXT = new Set(["script", "style", "title"]);
const VOID = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" "),
);
const BLOCKS = new Set("p div li tr h1 h2 h3 h4 h5 h6 blockquote hr table ul ol".split(" "));
const CELLS = new Set(["td", "th"]);
const HIDDEN_STYLE =
  /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*(?:0+(?:\.0*)?|\.0+)(?![\d.]))/i;
const MAX_LINK_LENGTH = 2_048;

interface Open {
  name: string;
  hides: boolean;
  /** Where the paragraph a new block would close stands in the stack, or -1. */
  paragraph: number;
}

/**
 * The text a person would read in an email's HTML, up to about `maxLength` characters. Senders
 * control every byte of it, so this is one pass: each character is looked at once and each element
 * opened and closed once, however deep they nest and however broken the tags are.
 */
export function emailHtmlText(html: string, maxLength: number): string {
  const parts: string[] = [];
  let length = 0;
  const stack: Open[] = [];
  const openCount = new Map<string, number>();
  let hidden = 0;
  let link: { href: string; start: number } | undefined;

  const write = (text: string) => {
    if (hidden || !text) return;
    parts.push(text);
    length += text.trim().length;
  };
  const endLink = () => {
    if (!link) return;
    const { href, start } = link;
    link = undefined;
    if (parts.slice(start).join("").trim() !== href)
      write(` (${href.length > MAX_LINK_LENGTH ? `${href.slice(0, MAX_LINK_LENGTH)}…` : href})`);
  };
  const closeTo = (depth: number) => {
    while (stack.length > depth) {
      const { name, hides } = stack.pop()!;
      openCount.set(name, openCount.get(name)! - 1);
      if (name === "a") endLink();
      if (BLOCKS.has(name)) write("\n");
      if (CELLS.has(name)) write("\t");
      if (hides) hidden -= 1;
    }
  };
  /** Closes the innermost element of that name and all inside it; a tag that closes nothing is skipped. */
  const close = (name: string) => {
    if (!openCount.get(name)) return;
    let depth = stack.length - 1;
    while (stack[depth]!.name !== name) depth -= 1;
    closeTo(depth);
  };
  const open = (name: string, attributes: string) => {
    if (!IN_HEAD.has(name)) close("head");
    const top = stack.at(-1);
    if (BLOCKS.has(name) && top && top.paragraph >= 0) closeTo(top.paragraph);
    if (name === "br") write("\n");
    if (name === "hr") write("\n");
    if (VOID.has(name)) return;
    const { hides, href } = readAttributes(attributes);
    const unshown = hides || UNSHOWN.has(name);
    const inside = stack.at(-1)?.paragraph ?? -1;
    stack.push({
      name,
      hides: unshown,
      paragraph: name === "p" ? stack.length : CELLS.has(name) || name === "table" ? -1 : inside,
    });
    openCount.set(name, (openCount.get(name) ?? 0) + 1);
    if (unshown) hidden += 1;
    if (name === "a") {
      endLink();
      if (href && !hidden) link = { href, start: parts.length };
    }
  };

  let at = 0;
  while (at < html.length && length < maxLength) {
    const next = html.indexOf("<", at);
    if (next !== at) {
      write(decodeHtmlEntities(html.slice(at, next < 0 ? undefined : next)));
      if (next < 0) break;
      at = next;
    }
    if (html.startsWith("<!--", at)) {
      const end = html.indexOf("-->", at + 4);
      at = end < 0 ? html.length : end + 3;
      continue;
    }
    const closing = html[at + 1] === "/";
    const from = at + (closing ? 2 : 1);
    if (!/[a-z!?]/i.test(html[from] ?? "")) {
      write("<");
      at += 1;
      continue;
    }
    const end = tagEnd(html, from);
    const tag = html.slice(from, end);
    at = end + 1;
    const name = /^[^\s/>]{0,40}/.exec(tag)![0].toLowerCase();
    if (closing) {
      close(name);
      continue;
    }
    if (/^[!?]/.test(name)) continue;
    open(name, tag.slice(name.length));
    if (RAW_TEXT.has(name)) {
      const end = new RegExp(`</${name}`, "gi");
      end.lastIndex = at;
      at = end.exec(html)?.index ?? html.length;
    }
  }
  closeTo(0);
  return normalizeArticleText(parts.join(""));
}

/** The `>` that ends a tag, past any in a quoted value; the end of the text when none does. */
function tagEnd(html: string, from: number): number {
  for (let at = from; at < html.length; at += 1) {
    const character = html[at];
    if (character === ">") return at;
    if ((character === '"' || character === "'") && /[=\s]/.test(html[at - 1]!)) {
      const quote = html.indexOf(character, at + 1);
      if (quote < 0) return html.length;
      at = quote;
    }
  }
  return html.length;
}

/** The attributes that decide what a person sees. */
function readAttributes(text: string): { hides: boolean; href?: string } {
  let hides = false;
  let href: string | undefined;
  const attribute = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  for (const [, name = "", double, single, bare] of text.matchAll(attribute)) {
    const value = double ?? single ?? bare ?? "";
    const key = name.toLowerCase();
    if (key === "hidden") hides = true;
    if (key === "style") hides ||= HIDDEN_STYLE.test(decodeHtmlEntities(value));
    if (key === "href") href ??= decodeHtmlEntities(value).trim();
  }
  return { hides, href: href && /^https?:\/\//i.test(href) ? href : undefined };
}
