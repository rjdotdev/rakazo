import { parsePullRequestUrl, pullRequestCacheId } from "@rakazo/contracts";
import { useContext } from "react";
import { LinkFaviconsPausedContext } from "./markdown";
import type { PullRequestLinkEntry } from "./pull-request";
import { extractUniquePullRequestEntries, PullRequestPreviewsContext } from "./pull-request";

type ParagraphHast = {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: ParagraphHast[];
};

function hastHref(node: ParagraphHast | undefined): string | undefined {
  const value = node?.properties?.href;
  return typeof value === "string" && value ? value : undefined;
}

function hastPlainText(node: ParagraphHast | undefined): string | undefined {
  const children = node?.children ?? [];
  if (!children.every((child) => child.type === "text")) return undefined;
  return children.map((child) => child.value ?? "").join("");
}

function solePullRequestHref(node: ParagraphHast | undefined): string | undefined {
  const parts = (node?.children ?? []).filter((child) => {
    if (child.type === "text") return Boolean(child.value?.trim());
    return child.type === "element";
  });
  const only = parts.length === 1 ? parts[0] : undefined;
  if (only?.tagName !== "a") return undefined;
  const href = hastHref(only)?.trim();
  const hrefRef = href ? parsePullRequestUrl(href) : null;
  if (!hrefRef) return undefined;
  const text = hastPlainText(only);
  const textRef = text ? parsePullRequestUrl(text) : null;
  if (!textRef || pullRequestCacheId(textRef) !== pullRequestCacheId(hrefRef)) return undefined;
  return href;
}

function paragraphPullRequestEntries(node: ParagraphHast | undefined): PullRequestLinkEntry[] {
  const hrefs: string[] = [];
  const walk = (current: ParagraphHast | undefined) => {
    if (!current || current.tagName === "code" || current.tagName === "pre") return;
    if (current.tagName === "a") {
      const href = hastHref(current);
      if (href) hrefs.push(href);
    }
    for (const child of current.children ?? []) walk(child);
  };
  walk(node);
  return extractUniquePullRequestEntries(hrefs);
}

export function MarkdownParagraph({
  node,
  children,
  ...props
}: React.ComponentPropsWithoutRef<"p"> & { node?: ParagraphHast }) {
  const source = useContext(PullRequestPreviewsContext);
  const paused = useContext(LinkFaviconsPausedContext);
  const paragraph = <p {...props}>{children}</p>;
  if (!source) return paragraph;
  const soleHref = solePullRequestHref(node);
  if (soleHref) return source.renderSole({ href: soleHref, paused, fallback: paragraph });
  const entries = paragraphPullRequestEntries(node);
  if (entries.length === 0) return paragraph;
  return (
    <>
      {paragraph}
      {source.renderList({ entries, paused })}
    </>
  );
}
