import { parsePullRequestUrl, pullRequestCacheId } from "@rakazo/contracts";
import type { ReactNode } from "react";
import { Fragment, useContext } from "react";
import {
  extractUniquePullRequestUrls,
  PullRequestPreviewsContext,
  usePullRequestPreview,
  usePullRequestPreviews,
} from "./pull-request";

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
  const href = hastHref(only);
  const hrefRef = href ? parsePullRequestUrl(href) : null;
  if (!hrefRef) return undefined;
  const text = hastPlainText(only);
  const textRef = text ? parsePullRequestUrl(text) : null;
  if (!textRef || pullRequestCacheId(textRef) !== pullRequestCacheId(hrefRef)) return undefined;
  return hrefRef.url;
}

function paragraphPullRequestHrefs(node: ParagraphHast | undefined): string[] {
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
  return extractUniquePullRequestUrls(hrefs);
}

function SolePullRequestParagraph({ href, fallback }: { href: string; fallback: ReactNode }) {
  const source = useContext(PullRequestPreviewsContext);
  const preview = usePullRequestPreview(source?.renderCard ? href : undefined);
  if (preview && source?.renderCard) {
    return <div className="my-1">{source.renderCard(preview)}</div>;
  }
  return fallback;
}

function PullRequestParagraphCards({ urls }: { urls: readonly string[] }) {
  const source = useContext(PullRequestPreviewsContext);
  const previews = usePullRequestPreviews(source?.renderCard ? urls : []);
  if (!source?.renderCard || previews.length === 0) return null;
  return (
    <div className="my-2 flex flex-col gap-2">
      {previews.map((preview) => (
        <Fragment key={preview.url}>{source.renderCard?.(preview)}</Fragment>
      ))}
    </div>
  );
}

export function MarkdownParagraph({
  node,
  children,
  ...props
}: React.ComponentPropsWithoutRef<"p"> & { node?: ParagraphHast }) {
  const paragraph = <p {...props}>{children}</p>;
  const soleHref = solePullRequestHref(node);
  if (soleHref) return <SolePullRequestParagraph href={soleHref} fallback={paragraph} />;
  const urls = paragraphPullRequestHrefs(node);
  if (urls.length === 0) return paragraph;
  return (
    <>
      {paragraph}
      <PullRequestParagraphCards urls={urls} />
    </>
  );
}
