/**
 * High-precision patterns for when the person on an outbound call explicitly asks not to be
 * called again. Used as a deterministic safety net alongside the call agent's `record_do_not_call`
 * tool, including when the callee hangs up immediately after speaking.
 */
const OPT_OUT_PATTERNS: readonly RegExp[] = [
  /\b(?:stop|quit|cease)\s+calling\b(?:\s+(?:me|us|here|this\s+(?:phone\s+)?number))?/i,
  /\bno\s+more\s+(?:phone\s+)?calls\b/i,
  /\bnever\s+call\s+(?:me|us|here|this\s+(?:phone\s+)?number|again)\b/i,
  /\b(?:do\s+not\s+call|dnc)\s+(?:list|registry)\b/i,
  /\b(?:put|add|place)\s+(?:me|us|my\s+(?:phone\s+)?number|this\s+(?:phone\s+)?number)\s+on\s+(?:your\s+|the\s+)?(?:do\s+not\s+call|dnc)\b/i,
  /\b(?:take|remove|delete)\s+(?:me|us|my\s+(?:phone\s+)?number|this\s+(?:phone\s+)?number)\s+(?:off|from)\s+(?:your\s+|the\s+)?(?:call(?:ing)?\s+)?(?:list|system|database|records)\b/i,
  /\b(?:remove|delete)\s+(?:my|this)\s+(?:phone\s+)?number\b/i,
  /\b(?:opt\s+(?:me|us)\s+out|unsubscribe\s+(?:me|us)\s+from\s+(?:phone\s+)?calls)\b/i,
  /\b(?:don't|do\s+not)\s+(?:ever\s+)?call\s+(?:me|us|here|this\s+(?:phone\s+)?number)\s+(?:again|anymore|any\s+more|ever|back)\b/i,
  /\b(?:don't|do\s+not)\s+(?:ever\s+)?call\s+(?:me|us|here|this\s+(?:phone\s+)?number)\b(?![\s,]*(?:before|after|until|till|on|at|between|during|unless|if|when|while|about|regarding|for|to)\b)/i,
];

type CallOptOutMatch = { matched: true; phrase: string } | { matched: false };

/** Detects explicit callee opt-out requests in a spoken transcript line. */
export function detectCallOptOut(text: string): CallOptOutMatch {
  const normalized = text
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u2010-\u2015-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return { matched: false };
  for (const pattern of OPT_OUT_PATTERNS) {
    const match = pattern.exec(normalized);
    if (match) return { matched: true, phrase: match[0].trim() };
  }
  return { matched: false };
}
