import { flushSync } from "react-dom";

/** Draws a change to a source's data into the running page at once. */
export function applyDataUpdate(apply: () => void) {
  flushSync(apply);
}
