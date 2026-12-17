import { useEffect, useState } from "react";
import { hostMessage } from "./host-messages.js";
import { openViaHost, webUrl } from "./inline.js";
import { useWords } from "./labels.js";

/** What the host reports about a button's run, while it asks the person and then does the work. */
type ActionState = "idle" | "confirming" | "running" | "done" | "failed";
const STATES: readonly string[] = ["idle", "confirming", "running", "done", "failed"];
const DONE_SHOWN_MS = 4000;

/**
 * Follows the host's reports for one run button. The host alone says when the person was asked,
 * when it runs and how it ended; a host that reports nothing leaves the button as it was.
 */
function useActionState(kind: "action" | "routine", id: string) {
  const [report, setReport] = useState<{ state: ActionState; message?: string }>({
    state: "idle",
  });
  useEffect(() => {
    function answer(event: MessageEvent) {
      const data = hostMessage(event);
      if (data?.type !== "rakazo-page:action-state" || data.kind !== kind || data.id !== id) return;
      if (typeof data.state !== "string" || !STATES.includes(data.state)) return;
      setReport({
        state: data.state as ActionState,
        message: typeof data.message === "string" ? data.message : undefined,
      });
    }
    window.addEventListener("message", answer);
    return () => window.removeEventListener("message", answer);
  }, [kind, id]);
  useEffect(() => {
    // A run that made something to open keeps its link until the next run.
    if (report.state !== "done" || webUrl(report.message)) return;
    const timer = setTimeout(() => setReport({ state: "idle" }), DONE_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [report.state]);
  return report;
}

/**
 * A button that asks the host to run something for the reader: its label while idle, then
 * waiting, working and done in the button itself. The host confirms with the person first.
 */
export function HostActionButton({
  kind,
  id,
  label,
  available,
  variant,
  request,
}: {
  kind: "action" | "routine";
  id: string;
  label: string;
  available: boolean;
  variant?: "quiet" | "primary";
  request: Record<string, unknown>;
}) {
  const words = useWords();
  const { state, message } = useActionState(kind, id);
  const made = state === "done" ? webUrl(message) : undefined;
  const busy = state === "confirming" || state === "running";
  const text =
    state === "confirming"
      ? words.t("waiting")
      : state === "running"
        ? words.t("working")
        : state === "done"
          ? words.t("done")
          : state === "failed"
            ? words.t("actionFailed")
            : label;
  const button = (
    <button
      type="button"
      className="rk-button rk-action"
      data-variant={variant === "primary" ? "primary" : undefined}
      data-state={state}
      disabled={!available || !id || busy}
      aria-busy={busy || undefined}
      title={state === "failed" ? message : undefined}
      onClick={() => window.parent?.postMessage({ ...request, id }, "*")}
    >
      {state === "running" ? <span className="rk-spinner" aria-hidden="true" /> : null}
      {state === "done" ? (
        <svg className="rk-done" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 6.5 5 9l4.5-6" />
        </svg>
      ) : null}
      <span aria-live="polite">{text}</span>
    </button>
  );
  if (!made) return button;
  return (
    <>
      {button}
      <a
        className="rk-link rk-action-open"
        href={made}
        rel="noopener noreferrer"
        onClick={openViaHost}
      >
        {words.t("open")}
      </a>
    </>
  );
}

/** Bounded inputs for an action, as the page's own fields hold them; the host checks each again. */
function actionValues(values: unknown): Record<string, string | number> | undefined {
  if (!values || typeof values !== "object") return undefined;
  const picked: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(values).slice(0, 8)) {
    if (typeof value === "string") picked[name] = value.slice(0, 500);
    else if (typeof value === "number" && Number.isFinite(value)) picked[name] = value;
  }
  return picked;
}

/**
 * Runs a write action the page declares in its page-actions comment. The host asks the reader to
 * allow the page's actions once, then to confirm each run; the page supplies only the action's id
 * and the values of its declared inputs.
 */
export function RunActionButton({
  label,
  action,
  values,
  variant = "quiet",
}: {
  label?: string;
  action: string;
  values?: Record<string, string | number>;
  variant?: "quiet" | "primary";
}) {
  const id = typeof action === "string" ? action.slice(0, 64) : "";
  const name = typeof label === "string" ? label : "";
  if (!name) return null;
  return (
    <HostActionButton
      kind="action"
      id={id}
      label={name}
      variant={variant}
      available={
        typeof document !== "undefined" && document.documentElement.hasAttribute("data-actions")
      }
      request={{ type: "rakazo-page:run-action", values: actionValues(values) }}
    />
  );
}
