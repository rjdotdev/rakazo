import type { ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { localDateKey } from "@rakazo/core";
import type { ModelEmulatorRequest } from "../model-emulator.js";

/** Exactly 100 characters, the longest name an alarm can have. */
const LONG_ALARM_LABEL =
  "Take the blue recycling bins and flat cardboard boxes to the street before the truck comes past at 8";

interface Scenario {
  ask: string;
  tool: "set_alarm" | "start_timer" | "list_alarms";
  args: Record<string, unknown>;
  /** Said when the Clock app got the request. */
  asked: (now: Date) => string;
  /** Said when the phone has no Clock app that takes the request. */
  noClock: string;
}

const day = (hour: number, minute: number, now: Date) =>
  now.getHours() * 60 + now.getMinutes() < hour * 60 + minute ? "today" : "tomorrow";

/** Adds the day an alarm rings, which the phone checks against its own clock. */
function toolArguments({ tool, args }: Scenario, now: Date) {
  if (tool !== "set_alarm") return args;
  const [hour, minute] = String(args.time).split(":").map(Number) as [number, number];
  const date = new Date(now);
  if (day(hour, minute, now) === "tomorrow") date.setDate(date.getDate() + 1);
  return { date: localDateKey(date), ...args };
}

/** What the scripted owner asks. Every ask is ASCII, the only text Maestro types on Android. */
const PHONE_ALARM_SCENARIOS: readonly Scenario[] = [
  {
    ask: "Wake me at 7",
    tool: "set_alarm",
    args: { time: "07:00", label: "Wake up" },
    asked: (now) =>
      `I asked your phone for an alarm at 7:00 ${day(7, 0, now)}. It did not confirm it, so please check your Clock app.`,
    noClock: "The alarm is not set: this phone has no Clock app that takes alarms from Rakazo.",
  },
  {
    ask: "20 minutes for the pasta",
    tool: "start_timer",
    args: { minutes: 20, label: "Pasta" },
    asked: () =>
      "I asked your phone for a 20-minute pasta timer. It did not confirm it, so please check your Clock app.",
    noClock: "The timer is not running: this phone has no Clock app that takes timers from Rakazo.",
  },
  {
    ask: "Set an alarm for 6:15",
    tool: "set_alarm",
    args: { time: "06:15", label: "Alarm" },
    asked: () => "I asked your phone for an alarm at 6:15. Please check your Clock app.",
    noClock: "The alarm is not set: this phone has no Clock app that takes alarms from Rakazo.",
  },
  {
    ask: "Cancel my 7 o'clock alarm",
    tool: "list_alarms",
    args: {},
    asked: () => "I found your alarms.",
    noClock:
      "I can't cancel alarms on an Android phone. Please stop the 7:00 alarm in your Clock app.",
  },
  {
    ask: "Remind me at 7:45 about the recycling",
    tool: "set_alarm",
    args: { time: "07:45", label: LONG_ALARM_LABEL },
    asked: (now) =>
      `I asked your phone for an alarm at 7:45 ${day(7, 45, now)}. It did not confirm it, so please check your Clock app.`,
    noClock: "The alarm is not set: this phone has no Clock app that takes alarms from Rakazo.",
  },
  {
    ask: "Wake me at 9:30",
    tool: "set_alarm",
    args: { time: "09:30", label: "Late start" },
    asked: () => "I asked your phone for an alarm at 9:30. Please check your Clock app.",
    noClock: "The alarm is not set: this phone has no Clock app that takes alarms from Rakazo.",
  },
  {
    ask: "Weck mich um 7",
    tool: "set_alarm",
    args: { time: "07:00", label: "Aufstehen" },
    asked: (now) =>
      `Ich habe dein Handy um einen Wecker für ${day(7, 0, now) === "today" ? "heute" : "morgen"} um 7:00 Uhr gebeten. Es hat ihn nicht bestätigt, also sieh bitte in deiner Uhr-App nach.`,
    noClock: "Der Wecker ist nicht gestellt: Auf diesem Handy gibt es keine passende Uhr-App.",
  },
  {
    ask: "20 Minuten Timer, bitte: Pasta",
    tool: "start_timer",
    args: { minutes: 20, label: "Pasta" },
    asked: () =>
      "Ich habe dein Handy um einen Timer über 20 Minuten für die Pasta gebeten. Es hat ihn nicht bestätigt, also sieh bitte in deiner Uhr-App nach.",
    noClock: "Der Timer läuft nicht: Auf diesem Handy gibt es keine passende Uhr-App.",
  },
];

const contentText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => String((part as { text?: unknown }).text ?? "")).join("")
      : "";

type Reply = { text: string } | { call: { name: string; arguments: Record<string, unknown> } };

/**
 * The next step a careful model takes: look the tool up, use it, then report only what its result
 * says. The app decides everything else: which tools exist, the approval and the phone's answer.
 */
function phoneAlarmReply(request: ModelEmulatorRequest, now: Date): Reply {
  const { messages } = request;
  let scenario: Scenario | undefined;
  let asked = -1;
  for (const [index, message] of messages.entries()) {
    if (message.role !== "user") continue;
    const text = contentText(message.content);
    const found = PHONE_ALARM_SCENARIOS.map((item) => ({ item, at: text.lastIndexOf(item.ask) }))
      .filter(({ at }) => at >= 0)
      .sort((a, b) => b.at - a.at || b.item.ask.length - a.item.ask.length)[0];
    if (found) {
      scenario = found.item;
      asked = index;
    }
  }
  if (!scenario || !request.tools?.length) return { text: "Hi! What can I do for you?" };
  const since = messages.slice(asked + 1);
  const calls = since.flatMap((message) => message.tool_calls ?? []);
  const use = calls.findLast((call) => call.function.name === "use_tool");
  const result = since.findLast((message) => use && message.tool_call_id === use.id);
  if (result) return { text: phoneAlarmAnswer(scenario, contentText(result.content), now) };
  const resumed = messages.some(
    (message) =>
      message.role === "user" &&
      contentText(message.content).includes("resuming after the user approved"),
  );
  if (!resumed && !calls.some((call) => call.function.name === "find_tool"))
    return { call: { name: "find_tool", arguments: { names: [scenario.tool] } } };
  return {
    call: {
      name: "use_tool",
      arguments: { name: scenario.tool, arguments: toolArguments(scenario, now) },
    },
  };
}

function phoneAlarmAnswer(scenario: Scenario, result: string, now: Date): string {
  if (result.includes("checkClockApp")) return scenario.asked(now);
  if (/denied this action/i.test(result))
    return "Okay, I did not set that alarm. Would you like a different time?";
  if (/"status":\s*"unsupported"/.test(result)) return scenario.noClock;
  if (/"status":\s*"expired"/.test(result))
    return "Your phone did not answer in time, so I could not set the alarm. Open this chat in the Rakazo app and send me a new message to try again.";
  return `That did not work: ${result.slice(0, 300)}`;
}

/** Serves the scripted model over the same streaming protocol as a real one. `now` is the phone's clock. */
export async function startPhoneAlarmModel(
  now: () => Promise<Date>,
  modelId = "phone-alarm-fixture",
) {
  let calls = 0;
  const requests: ModelEmulatorRequest[] = [];
  const server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/v1/models") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ object: "list", data: [{ id: modelId, object: "model" }] }));
      return;
    }
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ModelEmulatorRequest;
      requests.push(body);
      stream(response, modelId, phoneAlarmReply(body, await now()), `alarm-call-${++calls}`);
    })().catch((error: unknown) => {
      console.error("Scripted model failed", error);
      response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    modelId,
    requests,
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function stream(response: ServerResponse, model: string, reply: Reply, callId: string) {
  const send = (choices: unknown[], usage?: unknown) =>
    response.write(
      `data: ${JSON.stringify({ id: callId, object: "chat.completion.chunk", created: 0, model, choices, ...(usage ? { usage } : {}) })}\n\n`,
    );
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const delta =
    "text" in reply
      ? { role: "assistant", content: reply.text }
      : {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: callId,
              type: "function",
              function: {
                name: reply.call.name,
                arguments: JSON.stringify(reply.call.arguments),
              },
            },
          ],
        };
  send([{ index: 0, delta, finish_reason: null }]);
  send([{ index: 0, delta: {}, finish_reason: "text" in reply ? "stop" : "tool_calls" }]);
  send([], { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 });
  response.end("data: [DONE]\n\n");
}
