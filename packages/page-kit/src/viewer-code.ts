/**
 * A page's viewer code is its compiled layout, then its data block on a last line of its own. The
 * runtime splits them again, so a version that only changes data is drawn into the running page
 * instead of replacing it. A line break never occurs inside the JSON, so the mark can only be found
 * where it was written.
 */
const MARK = "\n/*rk-data*/";
const ASSIGN = "globalThis.__rakazoPageSources=";

export function withDataBlock(layout: string, sourcesJson: string | undefined): string {
  return sourcesJson === undefined ? layout : `${layout}${MARK}${ASSIGN}${sourcesJson};`;
}

export function splitViewerCode(code: string): {
  layout: string;
  data?: Record<string, unknown>;
} {
  const at = code.lastIndexOf(MARK);
  const tail = at < 0 ? "" : code.slice(at + MARK.length);
  if (!tail.startsWith(ASSIGN) || !tail.endsWith(";")) return { layout: code };
  try {
    const data: unknown = JSON.parse(tail.slice(ASSIGN.length, -1));
    return data && typeof data === "object" && !Array.isArray(data)
      ? { layout: code.slice(0, at), data: data as Record<string, unknown> }
      : { layout: code };
  } catch {
    return { layout: code };
  }
}
