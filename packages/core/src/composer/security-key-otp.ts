const YUBICO_OTP_LENGTH = 44;
const MODHEX_ALPHABET = new Set("cbdefghijklnrtuvCBDEFGHIJKLNRTUV");

/**
 * True when the trimmed message is a single 44-character ModHex token matching
 * the Yubico OTP format (accepting uppercase for Caps Lock).
 */
export function isYubicoOtp(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length !== YUBICO_OTP_LENGTH) return false;
  for (let index = 0; index < trimmed.length; index += 1) {
    if (!MODHEX_ALPHABET.has(trimmed[index]!)) return false;
  }
  return true;
}
