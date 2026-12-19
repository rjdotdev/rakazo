import { pageSaveErrors } from "../runs/tools/page-save.prompt.js";

const MAX_EDITS = 50;

type TextEdit = { find: string; replace: string };

function parseTextEdits(value: unknown, argument: string): TextEdit[] | string {
  if (!Array.isArray(value) || value.length === 0) return `${argument} must be a non-empty list.`;
  if (value.length > MAX_EDITS) return `Send at most ${MAX_EDITS} edits at once.`;
  const edits: TextEdit[] = [];
  for (const [index, item] of value.entries()) {
    const edit = item as Partial<TextEdit> | null;
    if (typeof edit?.find !== "string" || typeof edit.replace !== "string") {
      return `Edit ${index + 1}: needs find and replace strings.`;
    }
    edits.push({ find: edit.find, replace: edit.replace });
  }
  return edits;
}

/**
 * `text` with the edits a call sent under `argument` applied, all or none: each `find` must occur
 * exactly once in the result of the edits before it. `where` names the text in an error, as in
 * "the page". With `within`, each find must also sit inside one of those ranges (positions in
 * `text`), which are merged where they overlap and kept in step as edits change the length.
 */
export function editText(
  text: string,
  value: unknown,
  argument: string,
  where: string,
  within?: readonly { start: number; end: number }[],
): { ok: true; text: string } | { ok: false; error: string } {
  const edits = parseTextEdits(value, argument);
  if (typeof edits === "string") return { ok: false, error: edits };
  let next = text;
  // Positions in `next` that edits may touch, kept in step as earlier edits change its length.
  const spans: { start: number; end: number }[] = [];
  for (const { start, end } of [...(within ?? [])].sort((a, b) => a.start - b.start)) {
    const last = spans.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else spans.push({ start, end });
  }
  for (const [index, edit] of edits.entries()) {
    const label = `Edit ${index + 1}`;
    if (!edit.find) return { ok: false, error: `${label}: find is empty.` };
    const at = next.indexOf(edit.find);
    if (at === -1) return { ok: false, error: `${label}: find text was not found in ${where}.` };
    if (next.indexOf(edit.find, at + 1) !== -1) {
      return {
        ok: false,
        error: `${label}: find text occurs more than once; include more surrounding text.`,
      };
    }
    const found = at + edit.find.length;
    if (within) {
      if (!spans.some((span) => at >= span.start && found <= span.end))
        return { ok: false, error: `${label}: ${pageSaveErrors.outside}` };
      const grew = edit.replace.length - edit.find.length;
      for (const span of spans) {
        if (span.start >= found) span.start += grew;
        if (span.end >= found) span.end += grew;
      }
    }
    next = next.slice(0, at) + edit.replace + next.slice(found);
  }
  return { ok: true, text: next };
}
