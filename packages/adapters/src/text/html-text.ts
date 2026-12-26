/** A link's web address, unless its text already is that address. */
export function unseenLinkAddress(link: Element): string | undefined {
  const href = link.getAttribute("href")?.trim();
  return href && /^https?:\/\//i.test(href) && link.textContent?.trim() !== href ? href : undefined;
}

/** Read text for older message keys, the inbox body, and the delivery prompt. */
export async function htmlTextWithOmissions(
  html: string,
  omitSelector: string,
): Promise<{ originalText: string; text: string; filteredText: string }> {
  const { JSDOM } = await import("jsdom");
  // JSDOM runs no scripts and loads nothing unless asked to.
  const { document, HTMLElement, SVGElement } = new JSDOM(html).window;
  for (const element of document.querySelectorAll("head, script, style, template")) {
    element.remove();
  }
  for (const element of document.querySelectorAll("br")) element.replaceWith("\n");
  for (const element of document.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, h5, h6")) {
    element.append("\n");
  }
  const originalText = normalizeArticleText(document.body?.textContent ?? "");
  for (const element of document.querySelectorAll("[hidden], [style]")) {
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) continue;
    const { display, visibility, fontSize } = element.style;
    if (
      element.hasAttribute("hidden") ||
      display === "none" ||
      visibility === "hidden" ||
      Number.parseFloat(fontSize) === 0
    ) {
      element.remove();
    }
  }
  for (const element of document.querySelectorAll("blockquote, hr")) element.append("\n");
  for (const element of document.querySelectorAll("td, th")) element.append("\t");
  for (const link of document.querySelectorAll("a[href]")) {
    const address = unseenLinkAddress(link);
    if (address) link.append(` (${address})`);
  }
  const text = normalizeArticleText(document.body?.textContent ?? "");
  const omitted = document.querySelectorAll(omitSelector);
  if (!omitted.length) return { originalText, text, filteredText: text };
  for (const element of omitted) element.remove();
  return {
    originalText,
    text,
    filteredText: normalizeArticleText(document.body?.textContent ?? ""),
  };
}

export function normalizeArticleText(text: string): string {
  // Collapse runs before trimming line ends: /[ \t]+\n/ rescans long runs quadratically.
  return text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
