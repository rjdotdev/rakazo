import { describe, expect, it } from "vitest";
import { sanitizeEmlFilename, sanitizeHeaderValue } from "./rfc5322.js";

describe("sanitizeHeaderValue", () => {
  it("strips control characters and collapses CR/LF and whitespace", () => {
    expect(sanitizeHeaderValue("  Hello\r\n\tBcc: evil\x00\x7f  ")).toBe("Hello Bcc: evil");
  });
});

describe("sanitizeEmlFilename", () => {
  it("strips unsafe characters, path traversal, and duplicate .eml extensions", () => {
    expect(sanitizeEmlFilename("../../Q4 Report: Final?.eml")).toBe("Q4-Report-Final.eml");
    expect(sanitizeEmlFilename("Hello\r\nBcc: evil")).toBe("Hello-Bcc-evil.eml");
    expect(sanitizeEmlFilename("日本語", "message-abc")).toBe("message-abc.eml");
    expect(sanitizeEmlFilename("")).toBe("message.eml");
    expect(sanitizeEmlFilename("a".repeat(150)).length).toBeLessThanOrEqual(84);
  });
});
