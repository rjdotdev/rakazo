import { Trans, useLingui } from "@lingui/react/macro";
import type { RoutineConnectorCheckResult } from "@rakazo/contracts";
import type { CronPreset } from "@rakazo/core";
import {
  cronFromPreset,
  formatCron,
  missingRoutineConnectors,
  ROUTINE_STARTER_SCHEDULES,
} from "@rakazo/core";
import { cronLabels } from "@rakazo/i18n/cron";
import { routineMessageTriggerLabel } from "@rakazo/i18n/routine-event";
import { Button, SectionHeading } from "@rakazo/ui-web";
import { Check, MessageSquare } from "lucide-react";
import type { RoutineDraftState } from "../../../lib/routines/routine-draft";

export type RoutineGuideStep = "intent" | "trigger" | "connectors" | "review";

type StepState = {
  id: RoutineGuideStep;
  label: string;
  done: boolean;
  attention?: boolean;
};

/** Calm monochrome 4-step progress strip for creating a new routine. */
export function RoutineCreateSteps({
  steps,
  activeStep,
  onSelectStep,
}: {
  steps: readonly StepState[];
  activeStep: RoutineGuideStep;
  onSelectStep: (step: RoutineGuideStep) => void;
}) {
  const { t } = useLingui();
  return (
    <nav
      aria-label={t`Routine setup steps`}
      data-testid="routine-create-steps"
      className="mb-5 grid grid-cols-4 gap-1 rounded-xl bg-muted/60 p-1"
    >
      {steps.map((step, index) => {
        const active = step.id === activeStep;
        return (
          <button
            key={step.id}
            type="button"
            aria-current={active ? "step" : undefined}
            onClick={() => onSelectStep(step.id)}
            className={`flex min-w-0 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-label font-medium transition-colors duration-150 ${
              active
                ? "bg-background text-foreground shadow-sm dark:bg-input/50"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {step.attention ? (
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
            ) : step.done ? (
              <Check aria-hidden className="size-3 shrink-0 text-success" strokeWidth={2.25} />
            ) : (
              <span aria-hidden className="text-caption text-muted-foreground">
                {index + 1}
              </span>
            )}
            <span className="truncate">{step.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

type StarterTemplate = {
  id: string;
  label: string;
  name: string;
  prompt: string;
  schedule: CronPreset;
};

/** Quick starter ideas shown only while Name and Instruction are empty. */
export function RoutineStarterTemplates({
  onPick,
  onGuideInChat,
}: {
  onPick: (patch: Pick<RoutineDraftState, "name" | "prompt" | "schedules">) => void;
  onGuideInChat?: () => void;
}) {
  const { t } = useLingui();
  const templates: StarterTemplate[] = [
    {
      id: "inbox",
      label: t`Inbox brief`,
      name: t`Daily inbox brief`,
      prompt: t`Summarize unread Gmail messages and highlight anything urgent.`,
      schedule: ROUTINE_STARTER_SCHEDULES.inbox,
    },
    {
      id: "calendar",
      label: t`Calendar prep`,
      name: t`Morning calendar prep`,
      prompt: t`Review today's Google Calendar events and list key prep notes.`,
      schedule: ROUTINE_STARTER_SCHEDULES.calendar,
    },
    {
      id: "slack",
      label: t`Slack recap`,
      name: t`Daily Slack recap`,
      prompt: t`Summarize key updates and open questions from Slack.`,
      schedule: ROUTINE_STARTER_SCHEDULES.slack,
    },
    {
      id: "weekly",
      label: t`Weekly review`,
      name: t`Weekly review`,
      prompt: t`Review recent progress and list priorities for the coming week.`,
      schedule: ROUTINE_STARTER_SCHEDULES.weekly,
    },
  ];

  return (
    <div data-testid="routine-starter-templates" className="mb-4 flex flex-wrap gap-1.5">
      {templates.map((template) => (
        <Button
          key={template.id}
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            onPick({
              name: template.name,
              prompt: template.prompt,
              schedules: [template.schedule],
            })
          }
        >
          {template.label}
        </Button>
      ))}
      {onGuideInChat ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          data-testid="routine-guide-in-chat"
          onClick={onGuideInChat}
        >
          <MessageSquare aria-hidden className="size-3.5" strokeWidth={1.75} />
          <Trans>Set up in chat</Trans>
        </Button>
      ) : null}
    </div>
  );
}

function draftTriggerSummary(
  draft: RoutineDraftState,
  locale: string,
  t: ReturnType<typeof useLingui>["t"],
): string {
  const labels = cronLabels(locale);
  const parts: string[] = draft.schedules.map((preset) =>
    formatCron(cronFromPreset(preset), labels),
  );
  if (draft.watch) parts.push(t`When something changes`);
  if (draft.messageProvider) parts.push(routineMessageTriggerLabel(draft.messageProvider));
  if (draft.emailSenders) parts.push(t({ message: "Email", context: "routine trigger" }));
  if (draft.webhookEnabled) parts.push(t`When a webhook fires`);
  if (draft.githubEnabled) parts.push(t`Git event`);
  return parts.join(", ");
}

/** Read-first review summary shown in the final step before saving a new routine. */
export function RoutineReviewSummary({
  draft,
  connectorCheck,
  checkingConnectors,
}: {
  draft: RoutineDraftState;
  connectorCheck: RoutineConnectorCheckResult | null;
  checkingConnectors: boolean;
}) {
  const { t, i18n } = useLingui();
  const triggers = draftTriggerSummary(draft, i18n.locale, t);
  if (!triggers) return null;

  const missing = missingRoutineConnectors(connectorCheck);
  const connectorCount = connectorCheck?.connectors.length ?? 0;
  const connectorStatus = checkingConnectors
    ? t`Checking connectors…`
    : missing.length > 0
      ? t`Needs connection: ${missing.map((item) => item.name).join(", ")}`
      : connectorCount > 0
        ? t`All connectors ready`
        : t`No app connections needed`;

  return (
    <div
      data-testid="routine-review-summary"
      className="mt-5 rounded-xl border border-border bg-muted/40 px-3.5 py-3"
    >
      <SectionHeading variant="label">
        <Trans>Review</Trans>
      </SectionHeading>
      <dl className="mt-2 space-y-1.5 text-body-sm">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-muted-foreground">
            <Trans>Schedule</Trans>
          </dt>
          <dd className="min-w-0 truncate text-end text-foreground">{triggers}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-muted-foreground">
            <Trans>Connectors</Trans>
          </dt>
          <dd
            className={`min-w-0 truncate text-end ${
              missing.length > 0 ? "text-warning" : "text-foreground"
            }`}
          >
            {connectorStatus}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-muted-foreground">
            <Trans>Approvals</Trans>
          </dt>
          <dd className="min-w-0 truncate text-end text-foreground">
            {draft.useComputer
              ? t`Runs on your paired computer`
              : draft.inChat
                ? t`Runs in chat, asks before risky actions`
                : t`Asks in chat when approval is needed`}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-muted-foreground">
            <Trans>On failure</Trans>
          </dt>
          <dd className="min-w-0 truncate text-end text-foreground">
            {draft.useComputer
              ? t`Pauses if computer is offline or after 5 failures`
              : t`Pauses after 5 failed runs in a row`}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-muted-foreground">
            <Trans>Status</Trans>
          </dt>
          <dd className="min-w-0 truncate text-end text-foreground">
            {draft.active ? t`Active` : t`Paused`}
          </dd>
        </div>
      </dl>
    </div>
  );
}
