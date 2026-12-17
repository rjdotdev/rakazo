import { parseSkillMd } from "./agent-skill.js";

type SkillDiffLine = { kind: "same" | "added" | "removed"; text: string };

const MAX_DIFF_CELLS = 1_000_000;

export function diffSkillLines(before: string, after: string): SkillDiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const kept = (lines: string[], from: number, to: number): SkillDiffLine[] =>
    lines.slice(from, to).map((text) => ({ kind: "same", text }));
  const middle = diffMiddle(a.slice(head, a.length - tail), b.slice(head, b.length - tail));
  return [...kept(a, 0, head), ...middle, ...kept(a, a.length - tail, a.length)];
}

function diffMiddle(a: string[], b: string[]): SkillDiffLine[] {
  if ((a.length + 1) * (b.length + 1) > MAX_DIFF_CELLS) {
    return [
      ...a.map((text): SkillDiffLine => ({ kind: "removed", text })),
      ...b.map((text): SkillDiffLine => ({ kind: "added", text })),
    ];
  }
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i]![j] =
        a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const lines: SkillDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      lines.push({ kind: "removed", text: a[i++]! });
    } else {
      lines.push({ kind: "added", text: b[j++]! });
    }
  }
  while (i < a.length) lines.push({ kind: "removed", text: a[i++]! });
  while (j < b.length) lines.push({ kind: "added", text: b[j++]! });
  return lines;
}

type SkillEditState = { id: string; undone: boolean; seq: number };

function orderSkillEdits<T extends SkillEditState>(edits: readonly T[]): T[] {
  return [...edits].sort((x, y) => y.seq - x.seq);
}

export function skillEditActions<T extends SkillEditState>(
  edits: readonly T[],
): Array<T & { canRollBack: boolean; canRedo: boolean }> {
  return orderSkillEdits(edits).map((edit, index) => ({
    ...edit,
    canRollBack: index === 0 && !edit.undone,
    canRedo: index === 0 && edit.undone,
  }));
}

export function skillEditRestorable(
  current: { name: string; content: string },
  from: string,
  to: string,
): boolean {
  const parsed = parseSkillMd(to);
  return current.content === from && !("error" in parsed) && parsed.name === current.name;
}
