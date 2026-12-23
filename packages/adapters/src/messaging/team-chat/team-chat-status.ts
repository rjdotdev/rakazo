import { deadlineSignal, sanitizeMessagingLabel } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging";
import type { RunContext } from "../../runs/assembly/run-context.js";
import {
  COMPUTER_TOOL_NAMES,
  PAGE_BROWSER_TOOL_NAMES,
} from "../../runs/tools/run-tool-selection.js";
import { MESSAGING_SEND_TIMEOUT_MS } from "../messaging-platform-descriptor.js";
import { resolveMessagingThreadId } from "./team-chat-messaging.js";
import { adapterContext, addressedToBot, runScope } from "./team-chat-tools.js";

/** Steps can come many a second; the chat app hears of at most one in this long. */
export const WORKING_STATUS_THROTTLE_MS = 1_500;
/** Chat apps drop a status after a while (Slack after two minutes), so a long step sets it again. */
export const WORKING_STATUS_REFRESH_MS = 60_000;

/** The line a chat thread shows while a run works on its reply. Neither call ever throws. */
export interface WorkingStatus {
  show(text: string): void;
  /** Takes the line away for good, after any write still on its way. */
  clear(): Promise<void>;
}

/** Sends lines through `write` in order. The first one refused (false) or failed ends them. */
export function createWorkingStatus(write: (status: string) => Promise<boolean>): WorkingStatus {
  let wanted = "";
  let writing: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastWriteAt = 0;
  let ended = false;
  let mayShow = false;

  const send = async () => {
    const status = wanted;
    lastWriteAt = Date.now();
    const shown = await bestEffort("set the working status", write(status));
    writing = undefined;
    // A failed write may still have landed, so it is cleared too.
    mayShow ||= shown !== false;
    ended ||= !shown;
    if (!ended)
      schedule(wanted === status ? WORKING_STATUS_REFRESH_MS : WORKING_STATUS_THROTTLE_MS);
  };
  const schedule = (sinceLastWrite: number) => {
    clearTimeout(timer);
    const wait = lastWriteAt + sinceLastWrite - Date.now();
    const start = () => {
      writing = send();
    };
    if (wait <= 0) return start();
    timer = setTimeout(start, wait);
    timer.unref?.();
  };

  return {
    show(text) {
      if (ended || text === wanted) return;
      wanted = text;
      if (!writing) schedule(WORKING_STATUS_THROTTLE_MS);
    },
    async clear() {
      ended = true;
      clearTimeout(timer);
      await writing;
      if (mayShow) await bestEffort("clear the working status", write(""));
    },
  };
}

/** The working status of the team-chat thread a run answers in; absent when no platform has one. */
export function teamChatWorkingStatus(ctx: RunContext): WorkingStatus | undefined {
  const surface = ctx.deps.messaging?.surface;
  const setWorkingStatus = surface?.setWorkingStatus?.bind(surface);
  if (!setWorkingStatus) return undefined;
  let scope: ReturnType<typeof runScope> | undefined;
  return createWorkingStatus(async (status) => {
    scope ??= runScope(ctx);
    const found = await scope;
    // The bot may stay silent on what it only overheard, so it does not show that it is working.
    if (!found?.capabilities.workingStatus || !addressedToBot(found.waking)) return false;
    return setWorkingStatus(
      resolveMessagingThreadId(found.conversation.conversationId, found.waking.replyThreadId),
      status,
      {
        ...adapterContext(ctx, "working_status"),
        // Not the run's own signal: a cancelled run still clears its status.
        signal: deadlineSignal(MESSAGING_SEND_TIMEOUT_MS),
      },
    );
  });
}

const TOOL_STATUS = new Map([
  ["list_calendars", "is checking the calendar"],
  ["list_calendar_events", "is checking the calendar"],
  ["workspace_calendar", "is checking the calendar"],
  ["create_calendar_event", "is updating the calendar"],
  ["web_search", "is searching the web"],
  ["web_fetch", "is reading a web page"],
  ["read_email", "is checking email"],
  ["send_email", "is sending an email"],
  ["generate_image", "is making an image"],
  ["generate_video", "is making a video"],
]);

/**
 * What a tool call shows. The whole channel reads it, so it is only ever fixed text: never an
 * argument, a tool's id or the name someone gave a connection.
 */
export function toolWorkingStatus(name: string, connected: boolean): string {
  const status = TOOL_STATUS.get(name);
  if (status) return status;
  if (connected) return "is using a connected app";
  if (PAGE_BROWSER_TOOL_NAMES.has(name)) return "is browsing the web";
  return COMPUTER_TOOL_NAMES.has(name) ? "is using its computer" : "is working on it";
}

export function askingBotStatus(name: string): string {
  return `is asking ${sanitizeMessagingLabel(name)}`;
}
