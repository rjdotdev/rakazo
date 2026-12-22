import { Trans, useLingui } from "@lingui/react/macro";
import { runStatusLabel } from "@rakazo/i18n/activity";
import { SectionHeading } from "@rakazo/ui-web";
import { Progress, ProgressLabel } from "@rakazo/ui-web/components/ui/progress";
import { useRoutineHistory } from "./RoutineRunHistory";

export function RoutineScript({ routineId }: { routineId: string }) {
  const { i18n, t } = useLingui();
  const script = useRoutineHistory(routineId).data?.pages[0]?.script;
  if (!script) return null;
  const { code, replay, tokens } = script;
  const at = replay && new Date(replay.at).toLocaleString(i18n.locale || "en");
  const most = tokens ? Math.max(tokens.writing, tokens.replaying) : 0;
  const percent = tokens ? Math.abs(tokens.percent) : 0;
  return (
    <section data-testid="routine-script" className="mt-10 text-body text-muted-foreground">
      <SectionHeading>
        <Trans>Script</Trans>
      </SectionHeading>
      {code === null ? (
        <p className="mt-2">
          <Trans>Source withheld for privacy.</Trans>
        </p>
      ) : (
        <pre
          dir="ltr"
          className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-body-sm text-foreground"
        >
          <code>{code}</code>
        </pre>
      )}
      {replay ? (
        <p className="mt-2 flex justify-between gap-3 text-body-sm">
          <Trans>Last replayed {at}</Trans>
          <span>{replay.quiet ? t`No reply` : runStatusLabel("completed")}</span>
        </p>
      ) : null}
      {tokens ? (
        <div className="mt-4 space-y-2 rounded-md border p-3">
          <p>
            <Trans>Tokens per run</Trans>
          </p>
          <Progress value={(tokens.writing / most) * 100}>
            <ProgressLabel>
              <Trans>Writing script</Trans>
            </ProgressLabel>
          </Progress>
          <Progress value={(tokens.replaying / most) * 100}>
            <ProgressLabel>
              <Trans>Replaying script</Trans>
            </ProgressLabel>
          </Progress>
          <p className="text-foreground">
            {tokens.percent < 0 ? (
              <Trans>{percent}% fewer tokens</Trans>
            ) : tokens.percent > 0 ? (
              <Trans>{percent}% more tokens</Trans>
            ) : (
              <Trans>Same token use</Trans>
            )}
          </p>
        </div>
      ) : null}
    </section>
  );
}
