import { describe, expect, it } from "vitest";
import { buildSkillMd } from "./agent-skill.js";
import { diffSkillLines, skillEditActions, skillEditRestorable } from "./skill-edits.js";

describe("diffSkillLines", () => {
  it("marks removed, added and unchanged lines in order", () => {
    expect(diffSkillLines("a\nb\nc", "a\nx\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "x" },
      { kind: "same", text: "c" },
      { kind: "added", text: "d" },
    ]);
  });
});

describe("skillEditActions", () => {
  const edit = (id: string, seq: number, undone = false) => ({ id, undone, seq });

  it("offers roll back on the newest edit only", () => {
    const [newest, older] = skillEditActions([edit("a", 1), edit("b", 2)]);
    expect(newest).toMatchObject({ id: "b", canRollBack: true, canRedo: false });
    expect(older).toMatchObject({ id: "a", canRollBack: false, canRedo: false });
  });

  it("offers redo on the newest edit once it is rolled back", () => {
    const [newest, older] = skillEditActions([edit("a", 1), edit("b", 2, true)]);
    expect(newest).toMatchObject({ canRollBack: false, canRedo: true });
    expect(older).toMatchObject({ canRedo: false });
  });
});

describe("skillEditRestorable", () => {
  const md = (name: string, body: string) => buildSkillMd({ name, description: "d", body });

  it("restores only onto the content the edit produced, under the same name", () => {
    const current = { name: "Review", content: md("Review", "two") };
    expect(skillEditRestorable(current, current.content, md("Review", "one"))).toBe(true);
    expect(skillEditRestorable(current, md("Review", "other"), md("Review", "one"))).toBe(false);
    expect(skillEditRestorable(current, current.content, md("Renamed", "one"))).toBe(false);
    expect(skillEditRestorable(current, current.content, "not a skill")).toBe(false);
  });
});
