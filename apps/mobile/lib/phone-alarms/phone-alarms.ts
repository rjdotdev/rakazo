import type { CalendarResponse, PhoneAlarmOperation } from "@rakazo/contracts";
import { timerSeconds } from "@rakazo/contracts";
import { localDateKey } from "@rakazo/core";
import { requireOptionalNativeModule } from "expo-modules-core";

/** Android's Clock app takes a request without confirming it, so this only says it was asked. */
type AndroidClock = {
  setAlarm(hour: number, minute: number, label: string): boolean;
  startTimer(seconds: number, label: string): boolean;
};
type AppleAlarms = {
  /** Null when this iOS version has no alarms for apps. */
  authorize(): Promise<boolean | null>;
  setAlarm(hour: number, minute: number, label: string): Promise<string>;
  startTimer(seconds: number, label: string): Promise<string>;
  list(): Promise<{ id: string }[]>;
  cancel(id: string): Promise<void>;
};

const ok = (data: unknown): CalendarResponse => ({ status: "ok", data });
const clockTime = (time: string) => time.split(":").map(Number) as [number, number];
const unsupported: CalendarResponse = { status: "unsupported" };

/** The phone rings the next time its clock shows `time`, so any other day cannot be kept. */
function ringsOn(date: string, time: string) {
  const next = new Date();
  next.setHours(...clockTime(time), 0, 0);
  if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
  return localDateKey(next) === date;
}

export async function preparePhoneAlarm(
  operation: PhoneAlarmOperation,
  android: boolean,
): Promise<CalendarResponse | { perform: () => Promise<CalendarResponse> }> {
  if (android) {
    const clock = requireOptionalNativeModule<AndroidClock>("RakazoAlarms");
    if (!clock || operation.action === "list_alarms" || operation.action === "cancel_alarm")
      return unsupported;
    return {
      perform: async () => {
        const { label } = operation.input;
        if (
          operation.action === "set_alarm" &&
          !ringsOn(operation.input.date, operation.input.time)
        )
          return { status: "cancelled" };
        const asked =
          operation.action === "set_alarm"
            ? clock.setAlarm(...clockTime(operation.input.time), label)
            : clock.startTimer(timerSeconds(operation.input), label);
        return asked ? ok({ checkClockApp: true }) : unsupported;
      },
    };
  }
  const alarms = requireOptionalNativeModule<AppleAlarms>("RakazoAlarms");
  const allowed = await alarms?.authorize();
  if (!alarms || allowed == null) return unsupported;
  if (!allowed) return { status: "denied" };
  return {
    perform: async () => {
      switch (operation.action) {
        case "set_alarm": {
          const { date, time, label } = operation.input;
          if (!ringsOn(date, time)) return { status: "cancelled" };
          return ok({ id: await alarms.setAlarm(...clockTime(time), label) });
        }
        case "start_timer": {
          const { label } = operation.input;
          return ok({ id: await alarms.startTimer(timerSeconds(operation.input), label) });
        }
        case "list_alarms":
          return ok({ alarms: await alarms.list() });
        case "cancel_alarm": {
          const { id } = operation.input;
          const set = (await alarms.list()).some(
            (alarm) => alarm.id.toLowerCase() === id.toLowerCase(),
          );
          if (!set) return { status: "unavailable" };
          await alarms.cancel(id);
          return ok({ id });
        }
      }
    },
  };
}
