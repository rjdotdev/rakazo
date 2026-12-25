import { PhoneAlarmOperation } from "@rakazo/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { preparePhoneAlarm } from "./phone-alarms";

const native = vi.hoisted(() => ({
  authorize: vi.fn(),
  setAlarm: vi.fn(),
  startTimer: vi.fn(),
  list: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: () => native }));

// Friday, on the phone's own clock.
beforeEach(() => vi.useFakeTimers({ now: new Date(2026, 11, 25, 6, 30) }));
afterEach(() => vi.useRealTimers());

const id = "0B7E4C1A-52F3-4E0B-9C55-3D2A1F6E8B90";
const wake: PhoneAlarmOperation = {
  action: "set_alarm",
  input: { date: "2026-12-25", time: "07:00", label: "Wake up" },
};
const cancel: PhoneAlarmOperation = {
  action: "cancel_alarm",
  input: { id, alarm: "Wake up, 7:00" },
};

async function serve(operation: PhoneAlarmOperation, android: boolean) {
  const prepared = await preparePhoneAlarm(operation, android);
  return "status" in prepared ? prepared : prepared.perform();
}

it("sets an iPhone alarm only when performed, once the owner allowed it", async () => {
  native.authorize.mockResolvedValueOnce(null);
  expect(await preparePhoneAlarm(wake, false)).toEqual({ status: "unsupported" });
  native.authorize.mockResolvedValueOnce(false);
  expect(await preparePhoneAlarm(wake, false)).toEqual({ status: "denied" });
  native.authorize.mockResolvedValue(true);
  native.setAlarm.mockResolvedValue(id);
  const prepared = await preparePhoneAlarm(wake, false);
  expect(native.setAlarm).not.toHaveBeenCalled();
  expect("perform" in prepared && (await prepared.perform())).toEqual({
    status: "ok",
    data: { id },
  });
  expect(native.setAlarm).toHaveBeenCalledExactlyOnceWith(7, 0, "Wake up");
});

it("cancels only an iPhone alarm that is still set", async () => {
  native.authorize.mockResolvedValue(true);
  native.list.mockResolvedValueOnce([]);
  expect(await serve(cancel, false)).toEqual({ status: "unavailable" });
  expect(native.cancel).not.toHaveBeenCalled();
  native.list.mockResolvedValueOnce([{ id, hour: 7, minute: 0 }]);
  expect(await serve(cancel, false)).toEqual({ status: "ok", data: { id } });
  expect(native.cancel).toHaveBeenCalledWith(id);
});

it("cancels an iPhone alarm whose id comes in lowercase", async () => {
  native.authorize.mockResolvedValue(true);
  native.list.mockResolvedValueOnce([{ id, hour: 7, minute: 0 }]);
  const input = { ...cancel.input, id: id.toLowerCase() };
  expect(await serve({ action: "cancel_alarm", input }, false)).toMatchObject({ status: "ok" });
});

it("never claims that Android's Clock app saved the request", async () => {
  const timer: PhoneAlarmOperation = {
    action: "start_timer",
    input: { minutes: 20, label: "Pasta" },
  };
  native.startTimer.mockReturnValueOnce(true);
  expect(await serve(timer, true)).toEqual({ status: "ok", data: { checkClockApp: true } });
  native.startTimer.mockReturnValueOnce(false);
  expect(await serve(timer, true)).toEqual({ status: "unsupported" });
  expect(await serve(cancel, true)).toEqual({ status: "unsupported" });
});

it("turns the written time and duration into what the phone takes, within a day", async () => {
  const label = "Pasta";
  const alarm = (time: string) => ({
    action: "set_alarm",
    input: { date: "2026-12-25", time, label },
  });
  const timer = (input: object) => ({ action: "start_timer", input: { ...input, label } });
  native.setAlarm.mockReset().mockReturnValue(true);
  native.startTimer.mockReset().mockReturnValue(true);
  for (const request of [
    alarm("07:05"),
    alarm("23:59"),
    timer({ seconds: 1 }),
    timer({ hours: 1, minutes: 30, seconds: 5 }),
    timer({ minutes: 1_440 }),
  ])
    await serve(PhoneAlarmOperation.parse(request), true);
  expect(native.setAlarm.mock.calls).toEqual([
    [7, 5, label],
    [23, 59, label],
  ]);
  expect(native.startTimer.mock.calls).toEqual([
    [1, label],
    [5_405, label],
    [86_400, label],
  ]);
  for (const time of ["7:05", "24:00", "07:60"])
    expect(PhoneAlarmOperation.safeParse(alarm(time)).success).toBe(false);
  for (const input of [{}, { hours: 24, seconds: 1 }])
    expect(PhoneAlarmOperation.safeParse(timer(input)).error?.issues[0]?.message).toBe(
      "A timer needs hours, minutes or seconds, 24 hours at most in total.",
    );
});

it.each([
  ["later today", "06:30", "2026-12-25", true],
  ["tomorrow, once today's time has passed", "07:05", "2026-12-26", true],
  ["just past the time on the card", "07:00", "2026-12-25", false],
  ["exactly at the time on the card", "07:00", "2026-12-25", false, 0],
  ["a day too early", "06:30", "2026-12-26", false],
  ["the Monday of a weekday alarm", "06:30", "2026-12-28", false],
])("sets an alarm only for the day it rings: %s", async (_, now, date, rings, seconds = 1) => {
  vi.setSystemTime(new Date(`2026-12-25T${now}:0${seconds}`));
  native.authorize.mockResolvedValue(true);
  native.setAlarm.mockReset().mockReturnValue(id);
  const input = { ...wake.input, date };
  for (const android of [true, false]) {
    const { status } = await serve({ action: "set_alarm", input }, android);
    expect(status).toBe(rings ? "ok" : "cancelled");
  }
  expect(native.setAlarm).toHaveBeenCalledTimes(rings ? 2 : 0);
});
