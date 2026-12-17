const MARK = "\n/*rk-data*/";
const ASSIGN = "globalThis.__rakazoPageSources=";

export function withDataBlock(layout: string, sourcesJson: string | undefined): string {
  return sourcesJson === undefined ? layout : `${layout}${MARK}${ASSIGN}${sourcesJson};`;
}

function withoutDataShifts(layout: string): string {
  return layout
    .replace(/('data-rk': ")\d+:\d+:/g, "$1")
    .replace(/\s*\n\s*/, "\n")
    .trimEnd();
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
      ? { layout: withoutDataShifts(code.slice(0, at)), data: data as Record<string, unknown> }
      : { layout: code };
  } catch {
    return { layout: code };
  }
}
