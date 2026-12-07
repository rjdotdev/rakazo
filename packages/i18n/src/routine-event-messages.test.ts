import { describe, expect, it } from "vitest";
import { describeRoutineEventField, englishRoutineEventMessage } from "./routine-event-messages";

describe("describeRoutineEventField", () => {
  it("reads a numeric bound as a comparison, unquoted", () => {
    const words = (values: string[]) =>
      describeRoutineEventField("watch", "price", values, "en", englishRoutineEventMessage);
    expect(words(["<100"])).toBe("price is <100");
    expect(words([">=50", "<=100"])).toBe("price is >=50 and <=100");
    expect(words(["100"])).toBe('price has "100"');
    expect(words(["<10", "free"])).toBe('price is <10 or price has "free"');
  });
});
