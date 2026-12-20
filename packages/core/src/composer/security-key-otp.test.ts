import { describe, expect, it } from "vitest";
import { isYubicoOtp } from "./security-key-otp.js";

const SAMPLE_OTP = "ccccccbcgujhvkrhfnvfdjktuibkhlfnhgcrdtuvceij";

describe("isYubicoOtp", () => {
  it("accepts a 44-character lowercase ModHex token", () => {
    expect(SAMPLE_OTP).toHaveLength(44);
    expect(isYubicoOtp(SAMPLE_OTP)).toBe(true);
  });

  it("accepts all 16 ModHex letters in lowercase and uppercase", () => {
    const alphabet = "cbdefghijklnrtuv";
    expect(isYubicoOtp(alphabet.repeat(3).slice(0, 44))).toBe(true);
    expect(isYubicoOtp(alphabet.toUpperCase().repeat(3).slice(0, 44))).toBe(true);
  });

  it("accepts uppercase Caps Lock and mixed-case ModHex tokens", () => {
    expect(isYubicoOtp(SAMPLE_OTP.toUpperCase())).toBe(true);
    expect(isYubicoOtp(`${SAMPLE_OTP.slice(0, 22).toUpperCase()}${SAMPLE_OTP.slice(22)}`)).toBe(
      true,
    );
  });

  it("accepts a valid token with leading or trailing whitespace", () => {
    expect(isYubicoOtp(`  ${SAMPLE_OTP}\n`)).toBe(true);
    expect(isYubicoOtp(`\t${SAMPLE_OTP} `)).toBe(true);
  });

  it("rejects wrong lengths", () => {
    expect(isYubicoOtp("")).toBe(false);
    expect(isYubicoOtp(SAMPLE_OTP.slice(0, 43))).toBe(false);
    expect(isYubicoOtp(`${SAMPLE_OTP}c`)).toBe(false);
  });

  it("rejects characters outside the ModHex alphabet", () => {
    for (const bad of ["a", "m", "o", "p", "q", "s", "w", "x", "y", "z", "0", "-", "é"]) {
      expect(isYubicoOtp(`${SAMPLE_OTP.slice(0, 43)}${bad}`)).toBe(false);
    }
  });

  it("rejects internal whitespace and normal prose", () => {
    expect(isYubicoOtp(`${SAMPLE_OTP.slice(0, 22)} ${SAMPLE_OTP.slice(22)}`)).toBe(false);
    expect(isYubicoOtp(`${SAMPLE_OTP.slice(0, 22)}\n${SAMPLE_OTP.slice(22)}`)).toBe(false);
    expect(isYubicoOtp("Here is my note about security keys for today")).toBe(false);
    expect(isYubicoOtp(`key: ${SAMPLE_OTP}`)).toBe(false);
  });
});
