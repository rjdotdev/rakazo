import type { PageRoutineAction, PageRoutinePreview } from "@rakazo/contracts";
import type { PageActionStateName } from "@rakazo/core";
import { isServerUnreachable, isUnreadableResponse, newClientId } from "@rakazo/core";
import { useRef, useState } from "react";

type RunFromPage = PageRoutineAction & { revision: string; clientNonce: string };
/** How a button in the page can follow the run: asking, running and how it ended. */
export type PageRunReport = (state: PageActionStateName, message?: string) => void;
type Offer = { name: string; retry: boolean; cancel(): void; run(): void };

/** The web and native hosts render their own dialogs and share the same one-shot action. */
export function usePageRoutineConfirmation({
  preview,
  run,
  onStarted,
  onError,
}: {
  preview: (input: PageRoutineAction, signal: AbortSignal) => Promise<PageRoutinePreview>;
  run: (input: RunFromPage, signal: AbortSignal) => Promise<unknown>;
  onStarted: () => void;
  onError: (error: unknown, phase: "preview" | "run") => void;
}) {
  const pending = useRef<AbortSignal | null>(null);
  const [offer, setOffer] = useState<Offer | null>(null);

  async function prepare(input: PageRoutineAction, signal: AbortSignal, report?: PageRunReport) {
    if (signal.aborted || pending.current) return;
    pending.current = signal;
    report?.("confirming");
    function release() {
      signal.removeEventListener("abort", release);
      if (pending.current !== signal) return;
      if (signal.aborted) report?.("idle");
      pending.current = null;
      setOffer(null);
    }
    signal.addEventListener("abort", release, { once: true });
    try {
      const { name, revision } = await preview(input, signal);
      if (signal.aborted) return;
      const payload = { ...input, revision, clientNonce: newClientId() };
      function show(retry: boolean) {
        let used = false;
        setOffer({
          name,
          retry,
          cancel() {
            if (used) return;
            used = true;
            report?.("idle");
            release();
          },
          run() {
            if (used || signal.aborted) return;
            used = true;
            setOffer(null);
            report?.("running");
            void run(payload, signal).then(
              () => {
                if (!signal.aborted) {
                  release();
                  report?.("done");
                  onStarted();
                }
              },
              (error: unknown) => {
                if (signal.aborted) return;
                // Either way the run may have started, so Try again keeps the same nonce.
                if (isServerUnreachable(error) || isUnreadableResponse(error)) {
                  report?.("confirming");
                  show(true);
                } else {
                  release();
                  report?.("failed");
                  onError(error, "run");
                }
              },
            );
          },
        });
      }
      show(false);
    } catch (error) {
      release();
      if (!signal.aborted) {
        report?.("failed");
        onError(error, "preview");
      }
    }
  }

  return { prepare, offer };
}
