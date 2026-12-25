import { pageMarks } from "@rakazo/core";
import { pageViewerCode } from "@rakazo/page-kit/compile";
import { markPageSource } from "@rakazo/page-kit/page-source";

/**
 * The stored code with every element's place in the source on it, so its owner can comment on any
 * block. Undefined when it cannot be made; the page then opens without comments.
 */
export function markedPageCode(source: string): string | undefined {
  const marked = markPageSource(source);
  const code = marked === null ? undefined : pageViewerCode(marked);
  return code && pageMarks(code).length ? code : undefined;
}
