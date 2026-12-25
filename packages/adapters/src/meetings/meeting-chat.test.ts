import { expect, it } from "vitest";
import { readChatMeeting } from "./meeting-chat.js";
import { meetingTranscriptText } from "./meeting-transcript.js";

it("keeps a character spanning the transcript page boundary intact across tool calls", async () => {
  const turn = { speaker: "Sam", startMs: 0, text: "" };
  turn.text = `${"a".repeat(7_999 - meetingTranscriptText([turn]).length)}🎉 done`;
  const transcript = JSON.stringify([turn]);
  const prisma = {
    meetingSession: { findFirst: async () => ({ id: "meeting", transcript, attendees: null }) },
  } as unknown as Parameters<typeof readChatMeeting>[0];
  const read = (offset: number) =>
    readChatMeeting(prisma, { spaceId: "s", botId: "b" }, "meeting", offset);
  const first = await read(0);
  expect(first?.next_offset).toBe(7_999);
  const second = await read(first!.next_offset!);
  expect(second?.transcript).toBe("🎉 done");
  expect(second?.next_offset).toBeNull();
});

it("tells the chat once that the bot was held back in a call", async () => {
  const read = async (speechChoice: string | null, cameraOff: boolean | null, offset = 0) => {
    const row = { id: "meeting", transcript: "[]", attendees: null, speechChoice, cameraOff };
    const prisma = {
      meetingSession: { findFirst: async () => row },
    } as unknown as Parameters<typeof readChatMeeting>[0];
    return readChatMeeting(prisma, { spaceId: "s", botId: "b" }, "meeting", offset);
  };
  for (const choice of ["muted", "none", "ask"])
    expect(await read(choice, true)).toMatchObject({ muted: true, camera_off: true });
  expect(await read("muted", true, 1)).not.toHaveProperty("muted");
  expect(await read("external", null)).not.toHaveProperty("muted");
});
