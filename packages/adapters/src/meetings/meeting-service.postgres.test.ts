import { randomUUID } from "node:crypto";
import type { MeetingProvider } from "@rakazo/adapter-kit";
import { createAdapterContext } from "@rakazo/adapter-kit";
import { createDb, createThreadEvents, runAsSystem, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { MeetingEmulator } from "../providers/meeting/emulator/meeting-emulator.js";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createArtifactStore } from "../storage/artifact-store-factory.js";
import { reconcileBookingOwner } from "./calendar/calendar-bookings.js";
import { listChatTranscripts, readChatMeeting, recentChatMeetings } from "./meeting-chat.js";
import { ATTENDANCE_DEADLINE, MeetingService } from "./meeting-service.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;

describe.skipIf(!databaseUrl)("meeting transcript recovery in PostgreSQL", () => {
  it("commits a pending transcript and its Graphile backup together", async () => {
    const { prisma, pool } = createDb(databaseUrl!);
    const jobs = new GraphileJobPublisher(pool);
    const provider = new MeetingEmulator();
    const request = vi
      .spyOn(provider, "requestTranscript")
      .mockImplementation(async (recordingId) => ({
        id: `transcript-${recordingId}`,
        ready: false,
      }));
    const events = createThreadEvents(prisma);
    const publish = vi.spyOn(events, "publishSpaceChange");
    const service = new MeetingService({ prisma, jobs, provider, events });
    const organizationId = randomUUID();
    const userId = randomUUID();
    const spaceId = randomUUID();
    const botId = randomUUID();
    const email = "fixture@meeting.example.test";
    const actor = { userId, spaceId, email, isDeploymentOwner: false };
    const teammate = { spaceId, userId: randomUUID() };
    const outsider = { spaceId: randomUUID(), userId: randomUUID() };
    const artifactStore = createArtifactStore(".", prisma, {});
    try {
      await runAsSystem("seed meeting recovery fixture", async () => {
        const now = new Date();
        await prisma.user.create({ data: { id: userId, email, name: "Fixture" } });
        await prisma.organization.create({
          data: { id: organizationId, name: "Fixture", slug: organizationId, createdAt: now },
        });
        await prisma.space.create({ data: { id: spaceId, organizationId, name: "Fixture" } });
        await prisma.member.create({
          data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt: now },
        });
        await prisma.spaceMember.create({
          data: {
            id: randomUUID(),
            organizationId,
            userId,
            spaceId,
            role: "owner",
            createdAt: now,
          },
        });
        await prisma.bot.create({
          data: { id: botId, userId, spaceId, color: "ink", name: "Atlas" },
        });
      });
      const sessionId = await runAsTenant(actor, async () => {
        await service.join(actor, botId, "https://meet.google.com/abc-defg-hij", true);
        const { meetings } = await service.list(actor, botId);
        const sessionId = meetings[0]!.id;
        await service.leave(actor, sessionId);
        expect(publish).not.toHaveBeenCalledWith(spaceId, "artifacts");
        const pending = await prisma.meetingSession.findUniqueOrThrow({ where: { id: sessionId } });
        expect(pending.transcriptId).toBe(`transcript-recording-${sessionId}`);
        expect(pending.status).toBe("processing");
        const recents = await recentChatMeetings(prisma, { ...actor, botId });
        expect(recents).toMatchObject([
          { id: sessionId, status: "processing", sharedArtifact: null },
        ]);
        expect(await readChatMeeting(prisma, { ...actor, botId }, sessionId, 0)).toBeNull();

        request.mockImplementation(async (recordingId) => ({
          id: `transcript-${recordingId}`,
          ready: true,
        }));
        // A completion webhook is optional once Graphile holds the deadline check.
        await service.work({ sessionId, action: "transcript-check" });
        expect(publish).toHaveBeenCalledWith(spaceId, "artifacts");
        const result = await service.transcript(actor, sessionId);
        expect(result.turns[0]?.speaker).toBe("Alex Rivera");
        // Jordan never speaks, so only the provider's attendance names them.
        expect(result.attendees?.map(({ name }) => name)).toContain("Jordan Lee");
        expect(result.attendeesComplete).toBe(true);
        return sessionId;
      });
      await runAsTenant(teammate, async () => {
        const recents = await recentChatMeetings(prisma, { ...teammate, botId });
        expect(recents).toMatchObject([{ id: sessionId, status: "ready" }]);
        const catalog = await listChatTranscripts(prisma, { ...teammate, botId });
        expect(catalog.meetings).toMatchObject([{ meeting_id: sessionId }]);
        await expect(
          listChatTranscripts(prisma, { ...teammate, botId }, catalog.meetings[0]),
        ).resolves.toEqual({ meetings: [], next_before: null });
        const result = await readChatMeeting(prisma, { ...teammate, botId }, sessionId, 0);
        expect(result?.attendees).toContainEqual({ name: "Jordan Lee", in_call: ["5:12-19:00"] });
        const artifact = await prisma.artifact.findUniqueOrThrow({
          where: { meetingSessionId: sessionId },
        });
        const bytes = await artifactStore.get(
          artifact.storageKey,
          createAdapterContext(teammate, botId, "read-meeting-file"),
        );
        expect(Buffer.from(bytes).toString("utf8")).toBe(result?.transcript);
        expect(result?.transcript).toContain("Alex Rivera");
        await expect(
          service.deleteTranscript({ ...actor, ...teammate }, sessionId),
        ).rejects.toMatchObject({ kind: "NOT_FOUND" });
      });
      await runAsTenant(outsider, async () => {
        await expect(listChatTranscripts(prisma, { ...outsider, botId })).resolves.toEqual({
          meetings: [],
          next_before: null,
        });
        await expect(
          prisma.meetingSession.findUnique({ where: { id: sessionId } }),
        ).resolves.toBeNull();
        await expect(
          prisma.artifact.findUnique({ where: { meetingSessionId: sessionId } }),
        ).resolves.toBeNull();
      });
      await runAsTenant(actor, async () => {
        await service.deleteTranscript(actor, sessionId);
        await expect(
          prisma.artifact.findUnique({ where: { meetingSessionId: sessionId } }),
        ).resolves.toBeNull();
        await expect(
          prisma.meetingSession.findUniqueOrThrow({
            where: { id: sessionId },
            select: { attendees: true },
          }),
        ).resolves.toEqual({ attendees: null });
        await expect(
          readChatMeeting(prisma, { ...actor, botId }, sessionId, 0),
        ).resolves.toBeNull();
      });
      // Attendance that never becomes ready costs only the attendees, never the transcript.
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const deadline = vi
        .spyOn(AbortSignal, "timeout")
        .mockImplementation((ms) => timeout(ms === ATTENDANCE_DEADLINE ? 50 : ms));
      const reader: Required<Pick<MeetingProvider, "downloadAttendees">> = provider;
      const slow = vi.spyOn(reader, "downloadAttendees").mockImplementation(
        (_, signal) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
      );
      const privateSession = await runAsTenant(actor, async () => {
        await service.join(actor, botId, "https://meet.google.com/abc-defg-hij");
        const { meetings } = await service.list(actor, botId);
        const id = meetings[0]!.id;
        await service.leave(actor, id);
        const saved = await service.transcript(actor, id);
        expect(saved.artifactAvailable).toBe(false);
        expect(saved.turns[0]?.speaker).toBe("Alex Rivera");
        expect(saved.attendees).toBeUndefined();
        await expect(
          prisma.meetingSession.findUniqueOrThrow({ where: { id }, select: { attendees: true } }),
        ).resolves.toEqual({ attendees: null });
        deadline.mockRestore();
        slow.mockRestore();
        expect(await recentChatMeetings(prisma, { ...actor, botId })).toEqual([]);
        return id;
      });
      await runAsTenant(teammate, () =>
        expect(
          prisma.meetingSession.findUnique({ where: { id: privateSession } }),
        ).resolves.toBeNull(),
      );
      await runAsTenant(actor, async () => {
        await service.shareTranscript(actor, privateSession);
        await service.shareTranscript(actor, privateSession);
        expect(await prisma.artifact.count({ where: { meetingSessionId: privateSession } })).toBe(
          1,
        );
      });
      await runAsTenant(teammate, () =>
        expect(
          readChatMeeting(prisma, { ...teammate, botId }, privateSession, 0),
        ).resolves.toMatchObject({
          transcript: expect.stringContaining("Alex Rivera"),
        }),
      );
      await runAsTenant(teammate, () =>
        prisma.artifact.delete({ where: { meetingSessionId: privateSession } }),
      );
      await runAsTenant(actor, async () => {
        expect((await service.transcript(actor, privateSession)).artifactAvailable).toBe(false);
        await service.shareTranscript(actor, privateSession);
        expect((await service.transcript(actor, privateSession)).artifactAvailable).toBe(true);
      });
    } finally {
      await jobs.close();
      await pool.end();
    }
  });

  it("keeps one meeting's controls with its owner and asks again when a guest is added", async () => {
    const { prisma, pool } = createDb(databaseUrl!);
    const jobs = new GraphileJobPublisher(pool);
    const events = createThreadEvents(prisma);
    const publish = vi.spyOn(events, "publishSpaceChange");
    const service = new MeetingService({
      prisma,
      jobs,
      provider: new MeetingEmulator(),
      events,
      liveVoice: true,
      buildJoin: (input) => input,
    });
    const [organizationId, spaceId, botId, userId, teammateId, connectionId, scheduledId] =
      Array.from({ length: 7 }, () => randomUUID()) as [
        string,
        string,
        string,
        string,
        string,
        string,
        string,
      ];
    const as = (id: string) => ({
      userId: id,
      spaceId,
      email: `${id}@meeting.example.test`,
      isDeploymentOwner: false,
    });
    const owner = as(userId);
    const teammate = as(teammateId);
    const teammateConnectionId = randomUUID();
    const now = new Date();
    try {
      await runAsSystem("seed meeting control fixture", async () => {
        await prisma.organization.create({
          data: { id: organizationId, name: "Fixture", slug: organizationId, createdAt: now },
        });
        await prisma.space.create({ data: { id: spaceId, organizationId, name: "Fixture" } });
        for (const { userId, email } of [owner, teammate]) {
          await prisma.user.create({ data: { id: userId, email, name: "Fixture" } });
          const membership = { organizationId, userId, role: "member", createdAt: now };
          await prisma.member.create({ data: { id: randomUUID(), ...membership } });
          await prisma.spaceMember.create({ data: { id: randomUUID(), spaceId, ...membership } });
        }
        await prisma.bot.create({
          data: {
            id: botId,
            userId,
            spaceId,
            color: "ink",
            name: "Atlas",
            speakInInternalMeetings: true,
            speakInExternalMeetings: true,
          },
        });
        await prisma.meetingSession.create({
          data: {
            id: scheduledId,
            spaceId,
            botId,
            userId,
            provider: "emulator",
            platform: "zoom",
            status: "scheduled",
            scheduledFor: new Date(now.getTime() + 60_000),
            expiresAt: new Date(now.getTime() + 3_600_000),
          },
        });
        for (const [id, booker] of [
          [connectionId, userId],
          [teammateConnectionId, teammateId],
        ] as const) {
          await prisma.meetingCalendarConnection.create({
            data: { id, spaceId, userId: booker, provider: "emulator", externalCalendarId: id },
          });
          await prisma.meetingCalendarBooking.create({
            data: {
              connectionId: id,
              eventId: "review",
              sessionId: scheduledId,
              startsAt: new Date(now.getTime() + 60_000),
              linked: true,
              internalMeeting: true,
              configDigest: "fixture",
            },
          });
        }
      });
      const scheduled = async (actor = owner) =>
        (await runAsTenant(actor, () => service.controls(actor, botId, [scheduledId]))).get(
          scheduledId,
        );
      expect((await scheduled())?.speech?.state).toBe("on");
      expect(await scheduled(teammate)).toBeUndefined();
      for (const change of [{ speech: "muted" }, { cameraOff: true }] as const)
        await expect(
          runAsTenant(teammate, () => service.control(teammate, scheduledId, change)),
        ).rejects.toMatchObject({ kind: "NOT_FOUND" });

      await runAsTenant(owner, () => service.control(owner, scheduledId, { cameraOff: true }));
      await runAsTenant(owner, () => service.control(owner, scheduledId, { speech: "internal" }));
      expect(publish).toHaveBeenCalledWith(spaceId, "meetings");
      expect(await scheduled()).toEqual({
        speech: { state: "on", audience: "internal" },
        cameraOff: true,
      });
      // From its start until the provider reports, the call is listed so that it can be muted.
      const listed = () =>
        runAsTenant(owner, async () =>
          (await service.list(owner, botId)).meetings.find(({ id }) => id === scheduledId),
        );
      expect(await listed()).toBeUndefined();
      const startsAt = (scheduledFor: Date) =>
        runAsSystem("start the meeting", () =>
          prisma.meetingSession.update({
            where: { id: scheduledId },
            data: { scheduledFor, externalId: "fixture-bot" },
          }),
        );
      await startsAt(now);
      expect(await listed()).toMatchObject({ status: "joining", controls: { cameraOff: true } });
      await startsAt(new Date(now.getTime() + 60_000));

      // A calendar sync holds the moved meeting's new booking and then needs the old one.
      const movedId = randomUUID();
      const bookTeammateOn = (sessionId: string) =>
        prisma.meetingCalendarBooking.update({
          where: {
            connectionId_eventId: { connectionId: teammateConnectionId, eventId: "review" },
          },
          data: { sessionId },
        });
      await runAsSystem("book the moved meeting", async () => {
        await prisma.meetingSession.create({
          data: {
            id: movedId,
            spaceId,
            botId,
            userId: teammateId,
            provider: "emulator",
            platform: "zoom",
            status: "scheduled",
            bookedFor: { [`${teammateConnectionId}:review`]: { with: [] } },
            expiresAt: new Date(now.getTime() + 3_600_000),
          },
        });
        await bookTeammateOn(movedId);
      });
      let muted: Promise<unknown> = Promise.resolve();
      await runAsSystem("sync the moved meeting", () =>
        prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM meeting_sessions WHERE id = ${movedId} FOR UPDATE`;
            muted = runAsTenant(owner, () =>
              service.control(owner, scheduledId, { speech: "muted" }),
            ).catch((error: unknown) => error);
            await vi.waitFor(async () => {
              const waiting = await tx.$queryRaw<unknown[]>`
                SELECT 1 FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
              `;
              expect(waiting).toHaveLength(1);
            });
            await tx.$queryRaw`SELECT id FROM meeting_sessions WHERE id = ${scheduledId} FOR UPDATE`;
          },
          { timeout: 20_000 },
        ),
      );
      expect(await muted).toBeUndefined();
      const sessions = await runAsSystem("read both bookings", () =>
        prisma.meetingSession.findMany({ where: { id: { in: [scheduledId, movedId] } } }),
      );
      expect(sessions.map(({ speechChoice }) => speechChoice)).toEqual(["muted", "muted"]);
      await runAsSystem("remove the moved meeting", async () => {
        await bookTeammateOn(scheduledId);
        await prisma.meetingSession.delete({ where: { id: movedId } });
      });
      await runAsTenant(owner, () => service.control(owner, scheduledId, { speech: "internal" }));
      // One calendar sees the new guest. The other member's copy is still out of date.
      await runAsSystem("add an outside guest", () =>
        prisma.meetingCalendarBooking.update({
          where: { connectionId_eventId: { connectionId, eventId: "review" } },
          data: { internalMeeting: false },
        }),
      );
      expect((await scheduled())?.speech).toEqual({ state: "ask", audience: "external" });
      await runAsTenant(owner, () => service.control(owner, scheduledId, { speech: "external" }));
      expect((await scheduled())?.speech?.state).toBe("on");

      // The next owner has not accepted the audience the first one did.
      await runAsSystem("hand the booking to the other member", () =>
        prisma.$transaction(async (tx) => {
          await tx.meetingCalendarBooking.delete({
            where: { connectionId_eventId: { connectionId, eventId: "review" } },
          });
          await tx.meetingCalendarBooking.updateMany({
            where: { sessionId: scheduledId },
            data: { internalMeeting: false },
          });
          await reconcileBookingOwner(tx, scheduledId, now);
        }),
      );
      expect(await scheduled()).toBeUndefined();
      expect((await scheduled(teammate))?.speech?.state).toBe("ask");

      await runAsTenant(owner, async () => {
        await service.join(owner, botId, "https://meet.google.com/abc-defg-hij");
        const row = async () =>
          (await service.list(owner, botId)).meetings.find(({ id }) => id !== scheduledId)!;
        const { id, controls } = await row();
        expect(controls).toEqual({
          speech: { state: "on", audience: "external" },
          cameraOff: false,
        });
        await service.control(owner, id, { speech: "muted" });
        expect((await row()).controls?.speech?.state).toBe("muted");
        await prisma.bot.update({
          where: { id: botId },
          data: { speakInExternalMeetings: false },
        });
        await service.control(owner, id, { speech: "external" });
        expect((await row()).controls).toEqual({ speech: undefined, cameraOff: false });
        await service.leave(owner, id);
        expect((await row()).controls).toBeUndefined();
        // Only the owner's mute or unanswered question shows, not the bot's settings or no voice.
        for (const [speechChoice, muted] of [
          ["muted", true],
          ["ask", true],
          ["off", false],
          ["none", false],
        ] as const) {
          await prisma.meetingSession.update({
            where: { id },
            data: { status: "ended", speechChoice, cameraOff: true },
          });
          expect((await row()).heldBack).toEqual({ muted, cameraOff: true });
        }
        await expect(service.control(owner, id, { cameraOff: true })).rejects.toMatchObject({
          kind: "CONFLICT",
        });
      });
    } finally {
      await jobs.close();
      await pool.end();
    }
  });
});
