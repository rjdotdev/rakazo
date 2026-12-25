import { useLingui } from "@lingui/react/macro";
import type { MeetingControlChange, MeetingControls } from "@rakazo/contracts";
import type { MeetingControlAction } from "@rakazo/i18n/meeting";
import { meetingControlNotes } from "@rakazo/i18n/meeting";
import { Button } from "@rakazo/ui-web";
import type { QueryKey } from "@tanstack/react-query";
import { useSave } from "../../../lib/query/query";

export function useMeetingControl(stale: readonly QueryKey[]) {
  const { t } = useLingui();
  return useSave({
    save: (input: { id: string } & MeetingControlChange, rpc) => rpc.meetings.control(input),
    stale,
    failed: t`Could not update the bot in this meeting`,
  });
}

export function MeetingControlRow({
  controls,
  actions,
  disabled,
  onChange,
}: {
  controls: MeetingControls;
  actions: readonly MeetingControlAction[];
  disabled: boolean;
  onChange: (change: MeetingControlChange) => void;
}) {
  const notes = meetingControlNotes(controls);
  if (!notes.length && !actions.length) return null;
  return (
    <div className="flex flex-col gap-2 pt-2">
      {notes.length ? (
        <p className="text-body-sm text-muted-foreground">{notes.join(" ")}</p>
      ) : null}
      {actions.length ? (
        <div className="flex flex-wrap gap-2">
          {actions.map(({ label, change }) => (
            <Button
              key={label}
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => onChange(change)}
            >
              {label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
