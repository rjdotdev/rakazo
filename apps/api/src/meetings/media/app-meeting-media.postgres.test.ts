import { randomUUID } from "node:crypto";
import type { JobPublisher, MeetingProvider } from "@rakazo/adapter-kit";
import {
  EncryptedSecretStore,
  InMemoryRealtimeFanout,
  MeetingService,
  modelConnectionVoiceSecret,
} from "@rakazo/adapters";
import { configuredMeetingMedia, MEETING_MEDIA_PATH } from "@rakazo/adapters/meeting-media";
import { createDb, createThreadEvents, runAsSystem, runAsTenant } from "@rakazo/db";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { meetingRoutes } from "../meeting-routes.js";
import { appMeetingMedia } from "./app-meeting-media.js";

const postgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

postgres("meeting page of a call in progress (PostgreSQL)", () => {
  it("starts a silent bot's microphone only for the owner, and offers what its page can do", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const [organizationId, spaceId, botId, userId] = Array.from({ length: 4 }, () =>
      randomUUID(),
    ) as [string, string, string, string];
    const actor = { spaceId, userId, email: "owner@example.test", isDeploymentOwner: false };
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 3_600_000);
    const config = configuredMeetingMedia({
      MEETING_PUBLIC_ORIGIN: "https://rakazo.example.test",
      MEETING_LIVE_VOICE: "true",
      MEETING_SIGNING_KEY: "offline-meeting-signing-key-fixture",
    } as unknown as NodeJS.ProcessEnv)!;
    const jobs = { enqueueIn: vi.fn(async () => {}) } as unknown as JobPublisher;
    const meetings = new MeetingService({
      prisma,
      jobs,
      provider: { describe: () => ({ id: "emulator" }) } as unknown as MeetingProvider,
      events: createThreadEvents(prisma),
      liveVoice: true,
      buildJoin: config.buildJoin,
    });
    const secrets = new EncryptedSecretStore("offline-encryption-key-fixture");
    const media = appMeetingMedia({
      prisma,
      secrets,
      config,
      meetings,
      realtime: new InMemoryRealtimeFanout(),
      billingEnabled: false,
    } as unknown as Parameters<typeof appMeetingMedia>[0]);
    const app = new Hono();
    media.mount(app);
    const call = async (voice: boolean, cameraOff: boolean | null, scheduledFor?: Date) => {
      const id = randomUUID();
      await runAsSystem("seed a call in progress", () =>
        prisma.meetingSession.create({
          data: {
            id,
            spaceId,
            botId,
            userId,
            provider: "emulator",
            platform: "zoom",
            status: "joined",
            cameraOff,
            scheduledFor,
            expiresAt,
          },
        }),
      );
      const grant = new URL(media.pageUrl(id, expiresAt, voice)).hash.slice(1);
      const headers = { Authorization: `Bearer ${grant}`, "Content-Type": "application/json" };
      return {
        id,
        open: () => app.request(`${MEETING_MEDIA_PATH}/tile`, { headers }),
        // Accepted only while the bot may listen.
        listens: async () =>
          (
            await app.request(`${MEETING_MEDIA_PATH}/status`, {
              method: "POST",
              headers,
              body: JSON.stringify({ step: "audio", error: "Fixture" }),
            })
          ).status === 204,
        ready: async () =>
          (await (await app.request(`${MEETING_MEDIA_PATH}/session`, { headers })).json()).voice,
        controls: async () =>
          (await runAsTenant(actor, () => meetings.controls(actor, botId, [id]))).get(id),
      };
    };
    const speech = (enabled: boolean) =>
      runAsTenant(actor, () =>
        prisma.bot.update({ where: { id: botId }, data: { speakInExternalMeetings: enabled } }),
      );
    try {
      await runAsSystem("seed meeting page fixture", async () => {
        await prisma.organization.create({
          data: { id: organizationId, name: "Fixture", slug: organizationId, createdAt: now },
        });
        await prisma.space.create({ data: { id: spaceId, organizationId, name: "Fixture" } });
        await prisma.user.create({
          data: { id: userId, email: `${userId}@rakazo.test`, name: "Owner" },
        });
        const membership = { organizationId, userId, role: "member", createdAt: now };
        await prisma.member.create({ data: { id: randomUUID(), ...membership } });
        await prisma.spaceMember.create({ data: { id: randomUUID(), spaceId, ...membership } });
        await prisma.bot.create({
          data: { id: botId, spaceId, userId, color: "ink", name: "Atlas" },
        });
      });
      const silent = await call(true, false);
      await silent.open();
      expect((await silent.controls())?.speech?.state).toBe("off");
      await speech(true);
      expect(await silent.listens()).toBe(false);
      expect((await silent.controls())?.speech?.state).toBe("muted");
      await runAsTenant(actor, () => meetings.control(actor, silent.id, { speech: "external" }));
      expect(await silent.listens()).toBe(true);
      // Switched off and on again, it waits for the owner once more.
      await speech(false);
      expect(await silent.listens()).toBe(false);
      await speech(true);
      expect(await silent.listens()).toBe(false);

      const joinedAfter = await call(true, false);
      expect(await joinedAfter.listens()).toBe(true);

      // The owner has no voice connection, so connecting one later must not start it either.
      expect(await joinedAfter.ready()).toBe(false);
      expect((await joinedAfter.controls())?.speech?.state).toBe("muted");
      expect(await joinedAfter.listens()).toBe(false);
      await runAsTenant(actor, () =>
        meetings.control(actor, joinedAfter.id, { speech: "external" }),
      );
      expect(await joinedAfter.listens()).toBe(true);

      // The owner's click says why the bot cannot speak instead of being undone without a word.
      const routes = meetingRoutes({
        authed: { meetings: new Proxy({}, { get: () => ({ handler: (run: unknown) => run }) }) },
        deps: { meetings, meetingMedia: media },
      } as unknown as Parameters<typeof meetingRoutes>[0]).meetings as unknown as {
        control: (call: { input: object; context: object }) => Promise<void>;
      };
      const click = (id: string, change: object) =>
        runAsTenant(actor, () => routes.control({ input: { id, ...change }, context: { actor } }));
      const voiceless = await call(true, false);
      await click(voiceless.id, { speech: "muted" });
      await expect(click(voiceless.id, { speech: "external" })).rejects.toMatchObject({
        message: "Connect a voice provider in Voice settings.",
      });
      expect((await voiceless.controls())?.speech?.state).toBe("muted");
      await click(voiceless.id, { cameraOff: true });

      const unanswered = await call(true, false, now);
      expect(await unanswered.listens()).toBe(false);
      expect((await unanswered.controls())?.speech?.state).toBe("ask");
      await runAsTenant(actor, () =>
        meetings.control(actor, unanswered.id, { speech: "external" }),
      );
      expect(await unanswered.listens()).toBe(true);

      // Nor can a voice borrowed from Models settings that the owner first has to set up again.
      const saveSecret = async (plaintext: string) => {
        const { id, ciphertext } = await secrets.put(plaintext, {
          operationId: "fixture",
          traceId: "fixture",
          spaceId,
          userId,
          signal: new AbortController().signal,
        });
        await prisma.secret.create({ data: { id, userId, kind: "fixture", ciphertext } });
        return id;
      };
      const borrowVoice = (provider: string, plaintext: string) =>
        runAsSystem("borrow a voice", async () => {
          await prisma.userVoiceCredential.deleteMany({ where: { userId } });
          const secretId = await saveSecret(plaintext);
          const { id: credentialId } = await prisma.userVoiceCredential.create({
            data: { userId, provider, secretId },
          });
          await prisma.userVoicePreference.create({
            data: { userId, credentialId, voiceId: "fixture", isDefault: true },
          });
        });
      const connectModel = (provider: string, secret: object) =>
        runAsSystem("seed a model connection", async () => {
          const secretId = await saveSecret(JSON.stringify(secret));
          const data = { userId, provider, label: "Fixture", secretId };
          return (await prisma.userModelCredential.create({ data })).id;
        });
      const retained = await connectModel("xai", {
        kind: "api_key",
        key: "fixture-key",
        zeroDataRetention: true,
      });
      const endpoint = "http://127.0.0.1:9/v1";
      const local = await connectModel("openai-compatible", {
        kind: "openai_compatible",
        baseUrl: endpoint,
      });
      const speechServer = (credentialId: string) =>
        JSON.stringify({ kind: "model_speech", credentialId, endpoint, ttsModel: "fixture" });
      const asked = await call(true, false, now);
      await asked.open();
      for (const [provider, plaintext, allowed, message] of [
        ["xai", modelConnectionVoiceSecret("removed"), "", "Connect xAI in Models settings."],
        ["xai", modelConnectionVoiceSecret(retained), "", /keeps zero data retention/],
        ["xai", modelConnectionVoiceSecret(retained), "openai", /not allowed/],
        ["openai-compatible", speechServer("removed"), "", /^Choose the speech server again/],
        ["openai-compatible", speechServer("removed"), "openai", /not allowed/],
        ["openai-compatible", speechServer(local), "", /^Couldn't use the Self-hosted connection/],
      ] as const) {
        await borrowVoice(provider, plaintext);
        vi.stubEnv("RAKAZO_MODEL_PROVIDER_ALLOWLIST", allowed);
        for (const { id } of [voiceless, asked])
          await expect(click(id, { speech: "external" })).rejects.toMatchObject({
            message: typeof message === "string" ? message : expect.stringMatching(message),
          });
        expect((await voiceless.controls())?.speech?.state).toBe("muted");
        expect((await asked.controls())?.speech?.state).toBe("ask");
        // The page in a call counts it as no voice, so setting it up later starts nothing.
        const speaking = await call(true, false);
        expect(await speaking.ready()).toBe(false);
        expect((await speaking.controls())?.speech?.state).toBe("muted");
      }
      vi.unstubAllEnvs();

      const withoutVoice = await call(false, false);
      await withoutVoice.open();
      expect(await withoutVoice.controls()).toEqual({ speech: undefined, cameraOff: false });

      const previousRelease = await call(true, null);
      expect((await previousRelease.controls())?.cameraOff).toBeNull();
      for (const change of [{ cameraOff: true }, { speech: "external" }] as const)
        await expect(
          runAsTenant(actor, () => meetings.control(actor, previousRelease.id, change)),
        ).rejects.toMatchObject({ kind: "CONFLICT" });
      const unansweredBefore = await call(true, null, now);
      expect((await unansweredBefore.controls())?.speech?.state).toBe("ask");
      await speech(false);
      expect((await previousRelease.controls())?.speech?.state).toBe("off");
      await speech(true);
      await previousRelease.open();
      expect((await previousRelease.controls())?.cameraOff).toBe(false);
      await runAsTenant(actor, () =>
        meetings.control(actor, previousRelease.id, { cameraOff: true }),
      );
    } finally {
      await pool.end();
    }
  });
});
