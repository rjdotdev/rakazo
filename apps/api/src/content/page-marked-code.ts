import type { PageMark } from "@rakazo/contracts";
import { pageViewerCode } from "@rakazo/page-kit/compile";
import { markPageSource } from "@rakazo/page-kit/page-marks";

/**
 * The page's code with every element's place in the source on it, so its owner can comment on any
 * block, and those places. Undefined when it cannot be made; the page then opens without comments.
 */
export function markedPageCode(source: string): { code: string; marks: PageMark[] } | undefined {
  const marked = markPageSource(source);
  const code = marked === null ? undefined : pageViewerCode(marked.source);
  return marked && code ? { code, marks: marked.marks } : undefined;
}
