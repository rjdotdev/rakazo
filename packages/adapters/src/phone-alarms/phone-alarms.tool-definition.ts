import type { ConnectorTool } from "@rakazo/adapter-kit";
import { PhoneAlarmActions } from "@rakazo/contracts";
import * as z from "zod";

const UNCONFIRMED =
  "If the result says checkClockApp, never say it is set: say you asked the phone, and ask the owner to check their Clock app.";

const descriptions: Record<keyof typeof PhoneAlarmActions, string> = {
  set_alarm: `Set an alarm on the phone the owner is chatting from. date (YYYY-MM-DD) is the day it rings, which can only be the next time the phone's clock shows time (24-hour HH:MM), so today or tomorrow. Never offer an alarm for another day or a repeating one, and a routine cannot set one: tell the owner so, and offer at most a message at that time. For a time from now, such as in 6 hours, use start_timer. It cannot be changed later. ${UNCONFIRMED}`,
  start_timer: `Start a timer of up to 24 hours on the phone the owner is chatting from. Pass hours, minutes or seconds, leaving out zeros. It cannot be changed later. ${UNCONFIRMED}`,
  list_alarms:
    "List the alarms and timers bots set on the owner's iPhone, by id with their time or length. The id is only for cancel_alarm: never show it. Android cannot list them.",
  cancel_alarm:
    "Cancel an alarm or timer a bot set on the owner's iPhone. Use the id from setting it or from list_alarms. If several match, ask the owner which one. alarm is its name and its HH:MM time or its length, such as Wake up, 07:00, for them to approve. On Android the owner stops it in their Clock app.",
};

export const phoneAlarmTools: ConnectorTool[] = Object.entries(PhoneAlarmActions).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof PhoneAlarmActions],
    inputSchema: z.toJSONSchema(schema, { io: "input" }),
    readOnly: name === "list_alarms",
  }),
);
