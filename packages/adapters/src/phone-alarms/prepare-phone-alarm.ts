import { PhoneAlarmOperation, TimeZoneSchema } from "@rakazo/contracts";
import { nextDayAt, wallClock } from "@rakazo/core";
import { macAppFailure } from "../personal-calendar/mac-app.prompt.js";
import type { RunContext } from "../runs/assembly/run-context.js";
import { refusal } from "../runs/turn/tool-refusal.js";

/** The arguments the card shows, or why the phone would refuse them. The phone checks its own clock. */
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
  return { args: operation.input };
}
