import { i18n } from "@lingui/core";
import { expect, it } from "vitest";
import { chatMessageTriggerLabel } from "./routine-chat-app.js";

it("names a chat app's message trigger after the app", () => {
  i18n.load("en", {});
  i18n.activate("en");
  expect(chatMessageTriggerLabel("slack")).toBe("Slack message");
  expect(chatMessageTriggerLabel("teams")).toBe("Microsoft Teams message");
  expect(chatMessageTriggerLabel("telegram-work")).toBe("Telegram (work) message");
  expect(chatMessageTriggerLabel("mystery")).toBe("Message event");
});
