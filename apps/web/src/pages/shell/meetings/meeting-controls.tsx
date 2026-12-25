import { useLingui } from "@lingui/react/macro";
import type { MeetingControlChange, MeetingControls } from "@rakazo/contracts";
import type { MeetingControlAction } from "@rakazo/i18n/meeting";
import { meetingControlNotes } from "@rakazo/i18n/meeting";
import { Button } from "@rakazo/ui-web";
import { useLayoutEffect, useRef } from "react";
import { useSave } from "../../../lib/query/query";

type Control = { id: string } & MeetingControlChange;

export function useMeetingControl(
  options: Pick<Parameters<typeof useSave<Control>>[0], "stale" | "write" | "onSaved">,
) {
  const { t } = useLingui();
  return useSave({
    ...options,
    save: (input: Control, rpc) => rpc.meetings.control(input),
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
  const answeredIn = useRef<Element>(null);
  const answered = !actions.length;
  // An answered question takes its buttons away. The meeting's own menu is what is left to focus.
  useLayoutEffect(() => {
    if (answered && document.activeElement === document.body)
      answeredIn.current?.querySelector("button")?.focus();
    answeredIn.current = null;
  }, [answered]);
  if (!notes.length && !actions.length) return null;
  return (
    <div className="flex flex-col gap-2 pt-2">
      {notes.length ? (
        <p className="text-body-sm text-muted-foreground">{notes.join(" ")}</p>
      ) : null}
      {actions.length ? (
        <div className="flex flex-wrap gap-2">
          {actions.map(({ label, change }, index) => (
            <Button
              // The button that replaces a pressed one keeps its focus.
              key={index}
              variant="outline"
              size="sm"
              disabled={disabled}
              focusableWhenDisabled
              onClick={(event) => {
                answeredIn.current = event.currentTarget.closest("li");
                onChange(change);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
