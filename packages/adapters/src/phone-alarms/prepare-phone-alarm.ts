import { PhoneAlarmOperation, TimeZoneSchema } from "@rakazo/contracts";
import { nextDayAt, wallClock } from "@rakazo/core";
import type { FleetCardSummary } from "../approvals/approval-ask.js";
import { macAppFailure } from "../personal-calendar/mac-app.prompt.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { refusal } from "../runs/turn/tool-refusal.js";

/** The request its card asks about, or why the phone would refuse it. The phone checks its own clock. */
export async function preparePhoneAlarm(
  { deps, run }: RunContext,
  name: string,
  args: Record<string, unknown>,
) {
  const parsed = PhoneAlarmOperation.safeParse({ action: name, input: args });
  if (!parsed.success) return refusal("phone_alarm_args_invalid", parsed.error.issues[0]!.message);
  const operation = parsed.data;
  if (operation.action === "set_alarm") {
    const user = await deps.prisma.user.findUnique({
      where: { id: run.userId },
      select: { timezone: true },
    });
    const zone = TimeZoneSchema.safeParse(user?.timezone);
    const { date, time } = operation.input;
    if (zone.success && nextDayAt(time, wallClock(new Date(), zone.data)) !== date)
      return refusal("phone_alarm_wrong_day", macAppFailure(operation, "cancelled"));
  }
  return { args: operation.input, summary: cardSummary(operation) };
}

function cardSummary(operation: PhoneAlarmOperation): FleetCardSummary | undefined {
  switch (operation.action) {
    case "set_alarm": {
      const { date, time, label } = operation.input;
      const day = new Date(date).toLocaleDateString("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
        timeZone: "UTC",
      });
      return { title: `Set an alarm for ${day} at ${time}?`, lines: [label] };
    }
    case "start_timer": {
      const { label, ...input } = operation.input;
      const length = (["hour", "minute", "second"] as const).flatMap((unit) => {
        const count = input[`${unit}s`];
        return count
          ? [count.toLocaleString("en-US", { style: "unit", unit, unitDisplay: "long" })]
          : [];
      });
      return { title: `Start a timer for ${length.join(" ")}?`, lines: [label] };
    }
    case "cancel_alarm":
      return { title: "Cancel this alarm or timer?", lines: [operation.input.alarm] };
    case "list_alarms":
      return undefined;
  }
}
