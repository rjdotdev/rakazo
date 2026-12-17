import { useLingui } from "@lingui/react/macro";
import { runConfirmedPageAction } from "@rakazo/chat-ui/page-actions";
import type { PageActionPreview, PageActionValues } from "@rakazo/contracts";
import { useEffect, useRef, useState } from "react";
import type { RpcClient } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";
import { ConfirmDialog } from "../ConfirmDialog";
import type { PageActionReport } from "./page-action-report";

type Report = PageActionReport;
type Step = { kind: "allow" | "run"; preview: PageActionPreview; answer: (yes: boolean) => void };

/**
 * A page's write actions for its owner. The first time a page's actions are used, and again when
 * its declaration changes, the owner allows them as a set; every run is confirmed on its own.
 * The page reaches here only with an action's id and its declared inputs, and the server finds
 * the tool and fixed arguments in the stored page.
 */
export function usePageActions(rpc: RpcClient, pageId: string | null, version: number | undefined) {
  const { t } = useLingui();
  const scope = useRef<{ pageId: string | null; version?: number; signal: AbortSignal }>(null);
  const busy = useRef(false);
  const asking = useRef<((yes: boolean) => void) | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    scope.current = { pageId, version, signal: controller.signal };
    return () => {
      controller.abort();
      busy.current = false;
      // A question left open is answered no, so its run ends and its button goes back to idle.
      asking.current?.(false);
    };
  }, [pageId, version]);

  function ask(kind: Step["kind"], preview: PageActionPreview): Promise<boolean> {
    return new Promise((resolve) => {
      const answer = (yes: boolean) => {
        asking.current = null;
        setStep(null);
        resolve(yes);
      };
      asking.current = answer;
      setStep({ kind, preview, answer });
    });
  }

  async function run(request: { id: string; values?: PageActionValues }, report: Report) {
    const active = scope.current;
    if (!pageId || !version || active?.pageId !== pageId || active.version !== version) return;
    if (busy.current) return;
    busy.current = true;
    const { signal } = active;
    const input = { pageId, version, actionId: request.id, values: request.values };
    // A run cut short by another version or page leaves its button idle again.
    const finish: Report = (state, message) => {
      if (scope.current?.signal === signal) busy.current = false;
      if (signal.aborted) report("idle");
      else report(state, message);
    };
    report("confirming");
    try {
      const ran = await runConfirmedPageAction({
        preview: () => rpc.pages.actionPreview(input, { signal }),
        allow: () => rpc.pages.allowActions({ pageId, version }, { signal }),
        run: (confirmation) => rpc.pages.runAction({ ...input, confirmation }, { signal }),
        ask,
        onRunning: () => report("running"),
      });
      if (!ran) return finish("idle");
      finish("done");
    } catch (error) {
      if (signal.aborted) return finish("idle");
      const message = errorText(error, t`Could not run this action`);
      finish("failed", message);
    }
  }

  return {
    run,
    dialog: step ? <ActionDialog step={step} /> : null,
  };
}

function ActionDialog({ step }: { step: Step }) {
  const { t } = useLingui();
  const { preview } = step;
  if (step.kind === "allow") {
    return (
      <ConfirmDialog
        title={t`Let this page offer these actions?`}
        description={t`It can run only these, with your connected apps, and each run still asks you first.`}
        confirmLabel={t`Allow`}
        variant="default"
        onCancel={() => step.answer(false)}
        onConfirm={() => step.answer(true)}
      >
        <ul className="flex flex-col gap-1 text-body">
          {(preview.consent ?? []).map((action) => (
            <li key={`${action.label}:${action.does}`} className="flex flex-col">
              <span className="font-medium">{action.label}</span>
              <span className="text-body-sm text-muted-foreground">{action.does}</span>
            </li>
          ))}
        </ul>
      </ConfirmDialog>
    );
  }
  return (
    <ConfirmDialog
      title={preview.label}
      description={preview.does}
      confirmLabel={t`Run`}
      variant="default"
      onCancel={() => step.answer(false)}
      onConfirm={() => step.answer(true)}
    >
      {preview.details.length ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-body">
          {preview.details.map((detail) => (
            <div key={detail.name} className="contents">
              <dt className="text-muted-foreground">{detail.name}</dt>
              <dd className="min-w-0 break-words">{detail.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </ConfirmDialog>
  );
}
