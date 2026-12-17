import { flushSync } from "react-dom";

type Finish = (changed: string[], live: boolean) => void;
let observer: (() => Finish) | undefined;

/** The runtime's hook: it notes what the page says before a data change, and shows what moved after. */
export function observeDataUpdates(next: () => Finish) {
  observer = next;
}

/**
 * Draws a change to a source's data into the running page, then lets the observer flash what
 * moved and tell the host. `apply` returns the ids of the sources whose data really changed.
 */
export function applyDataUpdate(apply: () => string[], live: boolean) {
  const finish = observer?.();
  let changed: string[] = [];
  flushSync(() => {
    changed = apply();
  });
  if (changed.length) finish?.(changed, live);
}
