import { shippedHash } from "@rakazo/core";

/** Tells a piece of a page, or the values a card is drawn from, apart from others like it. */
export const fingerprint = (text: string) => shippedHash(text).toString(16).padStart(8, "0");
