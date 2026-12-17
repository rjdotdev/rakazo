import { flushSync } from "react-dom";

type Finish = () => void;
let observer: (() => Finish) | undefined;

/** The runtime's hook: it notes what the page says before a data change, and shows what moved after. */
export function observeDataUpdates(next: () => Finish) {
  observer = next;
}

/**
 * Draws a change to a source's data into the running page, then lets the observer flash what
 * moved. `apply` returns whether the data changed.
 */
export function applyDataUpdate(apply: () => boolean) {
  if (!observer) {
    apply();
    return;
  }
  const finish = observer();
  if (flushSync(apply)) finish();
}
