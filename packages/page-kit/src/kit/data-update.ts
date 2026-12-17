import { flushSync } from "react-dom";

type Finish = () => void;
let observer: (() => Finish) | undefined;

export function observeDataUpdates(next: () => Finish) {
  observer = next;
}

export function applyDataUpdate(apply: () => boolean) {
  if (!observer) {
    apply();
    return;
  }
  const finish = observer();
  if (flushSync(apply)) finish();
}
