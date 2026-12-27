import { randomUUID } from "node:crypto";
import type { MeetingJoinRequest } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { createDb, createThreadEvents, runAsSystem, runAsTenant } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import { RecallCalendarEmulator } from "../../providers/meeting/recall/calendar-emulator.js";
import { changeMeetingControls } from "../meeting-controls.js";
import { MeetingCalendarService } from "./calendar-service.js";

const postgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

type Member = "A" | "B";
type Meeting = "P" | "Q";
/** One meeting in one member's calendar. */
type Copy = `${Member}${Meeting}`;
type Step =
  | `${"book" | "skip" | "mute" | "allow" | "hide" | "show"} ${Copy}`
  | `move ${Meeting}`
  | `sync ${Member}`
  /** The same by a server of the previous release, which knows nothing of choices. */
  | `old ${Member}`
  /** The provider fails once: at reading a calendar, or at taking a bot out of a meeting. */
  | "fail list"
  | "fail unschedule";
/** What was last said for one calendar entry: silence, or its end with the leave of `by`. */
type Word = { silent: boolean; by?: Member; at: number };
type Call = { id: string; slot: number; owner: Member; silent: boolean; allowed: boolean };

const COPIES: Copy[] = ["AP", "AQ", "BP", "BQ"];
/** Every order of this many steps is walked. The longer ones that once failed are written out. */
const STEPS = 4;
/** Spaces that walk them side by side, to keep this fast. */
const SPACES = 10;

/** The rules in calendar-choices.ts for the voice or the camera, told by calendar entry. */
class Rules {
  readonly calls = new Map<string, Call>();
  readonly on = new Map<Copy, Call>();
  private readonly said = new Map<Copy, Word>();
  private readonly last = new Map<Copy, Call>();
  private readonly met = new Set<string>();
  private clock = 0;

  choose(copy: Copy, silent: boolean) {
    const call = this.on.get(copy)!;
    const word = { silent, by: call.owner, at: ++this.clock };
    Object.assign(call, { silent, allowed: !silent });
    const inCall = this.in(call);
    for (const each of inCall) this.said.set(each, word);
    if (!silent) return;
    for (const other of COPIES.filter((c) => inCall.some((each) => this.haveMet(each, c)))) {
      this.said.set(other, word);
      const elsewhere = this.on.get(other);
      if (elsewhere) this.silence(elsewhere, word);
    }
  }

  /** `now` says where each meeting is, which a calendar knows only about its own entries. */
  book(copy: Copy, id: string, slot: number, now: Record<Meeting, number>) {
    const mine = this.said.get(copy);
    const joined = this.calls.get(id);
    const here = joined
      ? this.in(joined)
      : COPIES.filter(
          (other) =>
            other !== copy &&
            this.last.get(other)?.slot === slot &&
            (other[0] !== copy[0] || now[other[1] as Meeting] === slot),
        );
    const words = here.flatMap((other) => this.said.get(other) ?? []);
    const at = Math.max(...words.map((word) => word.at));
    const latest = words.find((word) => word.at === at);
    const later = latest && (!mine || latest.at > mine.at);
    const undone = here.some(
      (other) => this.haveMet(copy, other) && this.said.get(other)?.at === at,
    );
    let word = mine;
    if (latest?.silent && (joined || later)) word = latest;
    else if (mine?.silent && later && undone) word = { silent: false, at: latest.at };

    const owner = copy[0] as Member;
    const call = joined ?? {
      id,
      slot,
      owner,
      silent: Boolean(word?.silent),
      allowed: Boolean(word && !word.silent && word.by === owner),
    };
    this.calls.set(id, call);
    this.on.set(copy, call);
    if (word) this.said.set(copy, word);
    if (word?.silent) this.silence(call, word);
    this.last.set(copy, call);
    for (const other of COPIES)
      if (joined && other[0] !== copy[0] && this.last.get(other) === call)
        this.met.add([copy, other].sort().join());
  }

  /** Leave to speak goes with the entry it was given for, and never to another owner. */
  settle(call: Call, owner: Member) {
    call.owner = owner;
    call.allowed &&= this.in(call).some((copy) => {
      const word = this.said.get(copy);
      return copy[0] === owner && word && !word.silent && word.by === owner;
    });
  }

  private in = (call: Call) => COPIES.filter((copy) => this.on.get(copy) === call);
  private haveMet = (one: Copy, other: Copy) => this.met.has([one, other].sort().join());
  private silence(call: Call, word: Word) {
    Object.assign(call, { silent: true, allowed: false });
    for (const copy of this.in(call)) this.said.set(copy, word);
  }
}

/** One Space whose two members have both meetings in their calendars. */
async function openSpace(prisma: PrismaClient) {
  const [org, spaceId, botId] = [randomUUID(), randomUUID(), randomUUID()];
  const users = { A: randomUUID(), B: randomUUID() };
  const owner = (member: Member) => ({ spaceId, userId: users[member] });
  const now = new Date("2026-11-18T10:00:00Z");
  const emulator = new RecallCalendarEmulator(now);
  const resolved = async () => {};
  const service = new MeetingCalendarService({
    prisma,
    provider: emulator.provider,
    jobs: { enqueue: resolved, enqueueIn: resolved, enqueueManyIn: resolved, cancel: resolved },
    webOrigin: "https://rakazo.example.test",
    oauthStateKey: "offline-fixture-key",
    enabled: () => true,
    buildJoin: (input: MeetingJoinRequest) => input,
    publish: resolved,
    now: () => now,
  } as unknown as ConstructorParameters<typeof MeetingCalendarService>[0]);
  const events = createThreadEvents(prisma);
  const failOnce = {
    list: () =>
      vi.spyOn(emulator.provider, "listEvents").mockImplementationOnce(() => {
        throw new Error("Fixture");
      }),
    unschedule: () =>
      vi.spyOn(emulator.provider, "unschedule").mockRejectedValueOnce(new Error("Fixture")),
  };
  const connections = {} as Record<Member, string>;
  const ids = {} as Record<Copy, string>;
  const place = (meeting: Meeting, slot: number) => {
    const start = new Date(now.getTime() + (24 + slot) * 3_600_000);
    for (const member of ["A", "B"] as const)
      emulator.revision(ids[`${member}${meeting}`], {
        start_time: start.toISOString(),
        end_time: new Date(start.getTime() + 1_800_000).toISOString(),
      });
  };

  const oldSync = async (member: Member) => {
    const read = () =>
      runAsSystem("read the calls", () => prisma.meetingSession.findMany({ where: { spaceId } }));
    const before = new Map((await read()).map((session) => [session.id, session]));
    await service.sync(connections[member]);
    for (const { id } of await read()) {
      const known = before.get(id);
      const data = {
        bookedFor: known?.bookedFor ?? {},
        bookedKey: known?.bookedKey ?? null,
        speechChoice: known?.speechChoice ?? null,
        cameraOff: known?.cameraOff ?? null,
      };
      await runAsSystem("book with the previous release", () =>
        prisma.meetingSession.update({ where: { id }, data }),
      );
    }
  };

  /** Runs the steps and compares every call after each one. */
  const run = async (steps: readonly Step[]) => {
    await runAsSystem("start with no bookings", async () => {
      await prisma.meetingCalendarBooking.deleteMany({
        where: { connectionId: { in: Object.values(connections) } },
      });
      await prisma.meetingCalendarRule.deleteMany({
        where: { connectionId: { in: Object.values(connections) } },
      });
      await prisma.meetingSession.deleteMany({ where: { spaceId } });
    });
    // The provider would otherwise hand a bot of the last walk to a new meeting at the same time.
    for (const id of Object.values(ids))
      await emulator.provider.unschedule(id, new AbortController().signal);
    const slots: Record<Meeting, number> = { P: 0, Q: 0 };
    place("P", 0);
    place("Q", 0);
    const speech = new Rules();
    const camera = new Rules();
    for (const [index, step] of steps.entries()) {
      const [action, target] = step.split(" ") as [string, string];
      const copy = target as Copy;
      const member = target[0] as Member;
      if (action === "move") {
        slots[target as Meeting] += 1;
        place(target as Meeting, slots[target as Meeting]);
        continue;
      }
      if (action === "fail") {
        failOnce[target as keyof typeof failOnce]();
        continue;
      }
      if (["mute", "allow", "hide", "show"].includes(action)) {
        const silent = action === "mute" || action === "hide";
        const both = action === "mute" || action === "allow";
        const { id, owner: by } = speech.on.get(copy)!;
        await runAsTenant(owner(by), () =>
          changeMeetingControls({ prisma, events }, owner(by), id, {
            speech: both ? (silent ? "muted" : "external") : undefined,
            cameraOff: silent,
          }),
        );
        if (both) speech.choose(copy, silent);
        camera.choose(copy, silent);
      } else if (action === "sync") await service.sync(connections[member]);
      else if (action === "old") await oldSync(target as Member);
      else
        await runAsTenant(owner(member), () =>
          service.updateSelection(
            owner(member),
            botId,
            ids[copy],
            action === "book" ? "once" : "skip",
          ),
        );
      const { bookings, sessions } = await runAsSystem("read the calls", async () => ({
        bookings: await prisma.meetingCalendarBooking.findMany({
          where: { connectionId: { in: Object.values(connections) } },
        }),
        sessions: await prisma.meetingSession.findMany({ where: { spaceId } }),
      }));
      for (const rules of [speech, camera]) {
        for (const entry of COPIES) {
          const id = bookings.find(
            ({ eventId, linked }) => linked && eventId === ids[entry],
          )?.sessionId;
          if (!id) rules.on.delete(entry);
          else if (rules.on.get(entry)?.id !== id)
            rules.book(entry, id, slots[entry[1] as Meeting], slots);
        }
        for (const session of sessions) {
          const call = rules.calls.get(session.id);
          if (call) rules.settle(call, session.userId === users.A ? "A" : "B");
        }
      }
      // What that server booked gets its choices from the next step.
      if (action === "old") continue;
      for (const { id, silent, allowed } of new Set(speech.on.values())) {
        const { speechChoice, cameraOff } = sessions.find((session) => session.id === id)!;
        const actual = { speechChoice, cameraOff: Boolean(cameraOff) };
        expect(actual, steps.slice(0, index + 1).join(", ")).toEqual({
          speechChoice: silent ? "muted" : allowed ? "external" : null,
          cameraOff: camera.calls.get(id)!.silent,
        });
      }
    }
    return speech;
  };

  await runAsSystem("seed the choices fixture", async () => {
    await prisma.organization.create({
      data: { id: org, name: "Fixture", slug: org, createdAt: now },
    });
    await prisma.space.create({ data: { id: spaceId, name: "Fixture", organizationId: org } });
    for (const userId of Object.values(users)) {
      await prisma.user.create({
        data: { id: userId, name: "Fixture", email: `${userId}@rakazo.test` },
      });
      const membership = { organizationId: org, userId, role: "member", createdAt: now };
      await prisma.member.create({ data: { id: randomUUID(), ...membership } });
      await prisma.spaceMember.create({ data: { id: randomUUID(), spaceId, ...membership } });
    }
    await prisma.bot.create({
      data: { id: botId, spaceId, userId: users.A, name: "Atlas", color: "ink" },
    });
  });
  for (const member of ["A", "B"] as const) {
    const actor = owner(member);
    await runAsTenant(actor, async () => {
      const { state, authorizationUrl } = await service.authorization.begin(actor, "web");
      const code = new URL(authorizationUrl).searchParams.get("code")!;
      await service.authorization.completeFromBrowser(actor.userId, state, code);
      const { id } = await prisma.meetingCalendarConnection.findFirstOrThrow({ where: actor });
      connections[member] = id;
      const { events } = await service.upcoming(actor, botId);
      ids[`${member}P`] = events[0]!.id;
      // The third event shares its link with the first.
      ids[`${member}Q`] = events.at(-1)!.id;
    });
  }

  const close = () =>
    runAsSystem("clean the choices fixture", async () => {
      await prisma.organization.deleteMany({ where: { id: org } });
      await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
    });
  return { run, close };
}

/** The steps that change something after these. */
const next = (steps: readonly Step[]): Step[] => {
  const booked = new Set<Copy>();
  const behind = new Set<Member>();
  for (const step of steps) {
    const [action, target] = step.split(" ") as [string, string];
    if (action === "book") booked.add(target as Copy);
    if (action === "skip") booked.delete(target as Copy);
    if (action === "move") {
      for (const member of ["A", "B"] as const)
        if (booked.has(`${member}${target as Meeting}`)) behind.add(member);
    } else if (["book", "skip", "sync"].includes(action)) behind.delete(target[0] as Member);
  }
  if (!steps.length) return ["book AP"];
  return [
    ...COPIES.map((copy): Step => (booked.has(copy) ? `skip ${copy}` : `book ${copy}`)),
    ...COPIES.filter((copy) => booked.has(copy)).flatMap((copy): Step[] => [
      `mute ${copy}`,
      `allow ${copy}`,
    ]),
    "move P",
    "move Q",
    ...[...behind].map((member): Step => `sync ${member}`),
  ];
};
const orders = function* (steps: Step[] = []): Generator<Step[]> {
  if (steps.length === STEPS) {
    // Choices are carried only by a step that can book.
    if (/^(book|sync)/.test(steps.at(-1)!)) yield steps;
  } else for (const step of next(steps)) yield* orders([...steps, step]);
};

postgres("choices carried between bookings (PostgreSQL)", () => {
  it("follows the rules in every short order of booking, choosing, skipping and moving", async () => {
    const { prisma, pool } = createDb(process.env.DATABASE_URL!);
    const spaces: Awaited<ReturnType<typeof openSpace>>[] = [];
    try {
      for (let index = 0; index < SPACES; index += 1) spaces.push(await openSpace(prisma));
      const ending = async (copy: Copy, steps: string) => {
        const rules = await spaces[0]!.run(steps.split(", ") as Step[]);
        const { silent, allowed } = rules.on.get(copy)!;
        return silent ? "muted" : allowed ? "allowed" : "unanswered";
      };
      for (const [what, copy, steps, state] of [
        [
          "a mute on the old time, after the other calendar moved on",
          "AP",
          "book AP, book BP, move P, sync B, mute AP, sync A",
          "muted",
        ],
        [
          "leave to speak, then another event in the same room",
          "AQ",
          "book AP, allow AP, skip AP, book AQ",
          "unanswered",
        ],
        [
          "an event's own mute, while another one spoke in its place",
          "AP",
          "book AP, mute AP, skip AP, book AQ, allow AQ, move P, book AP",
          "muted",
        ],
        [
          "the other member's newer mute, after the meeting moved",
          "BP",
          "book BP, allow BP, book AP, skip AP, skip BP, book AP, mute AP, skip AP, move P, book BP",
          "muted",
        ],
        [
          "a mute undone after the move, then another event in the old room",
          "AQ",
          "book AP, mute AP, move P, sync A, allow AP, book AQ",
          "unanswered",
        ],
        [
          "the other member's later unmute",
          "BP",
          "book BP, mute BP, book AP, skip BP, skip AP, book AP, allow AP, skip AP, book BP",
          "unanswered",
        ],
        [
          "the other member's later unmute, after the meeting moved",
          "BP",
          "book BP, mute BP, book AP, skip BP, skip AP, book AP, allow AP, skip AP, move P, book BP",
          "muted",
        ],
        [
          "a mute, then leave to speak for the event that stayed in the call",
          "AP",
          "book AP, book AQ, mute AP, skip AP, allow AQ, move P, book AP",
          "muted",
        ],
        [
          "leave to speak given after the event left the call",
          "AQ",
          "book AP, book AQ, skip AQ, allow AP, move Q, book AQ",
          "unanswered",
        ],
        [
          "leave to speak given before the event joined the call",
          "AQ",
          "book AP, allow AP, book AQ, move Q, sync A",
          "unanswered",
        ],
        [
          "leave to speak, after the event it was given for has left the call",
          "AQ",
          "book AP, allow AP, book AQ, skip AP",
          "unanswered",
        ],
        [
          "leave to speak given while both events were in the call",
          "AQ",
          "book AP, book AQ, allow AP, skip AP",
          "allowed",
        ],
        [
          "a mute, after the previous release moved the booking",
          "AP",
          "book AP, mute AP, move P, old A, sync A",
          "muted",
        ],
        [
          "a mute, after the camera was hidden where the previous release booked",
          "AP",
          "book AP, mute AP, move P, old A, hide AP",
          "muted",
        ],
        [
          "leave to speak where the previous release booked, after an older mute",
          "AP",
          "book AP, mute AP, move P, old A, allow AP",
          "allowed",
        ],
      ] as const)
        expect([what, await ending(copy, steps)]).toEqual([what, state]);

      // In each of these an entry once had records on two sessions, and their random ids decided
      // which one counted.
      for (const [copy, steps] of [
        ["AQ", "book AP, book AQ, mute AQ, move Q, book BQ, skip AQ, allow AP, move P, book AQ"],
        ["AP", "book AP, allow AP, move P, old A, mute AP, move P, sync A"],
        ["AP", "book AP, move P, old A, sync A, mute AP, move P, sync A"],
        // Picked for the other member's call and skipped again, while the provider fails.
        ...["unschedule", "list"].map(
          (call) =>
            [
              "AP",
              `book AP, mute AP, skip AP, move P, book BP, fail list, book AP, fail ${call}, skip AP, allow BP, sync A, skip BP, book AP`,
            ] as const,
        ),
      ] as const)
        for (let time = 0; time < 12; time += 1)
          expect([steps, await ending(copy, steps)]).toEqual([steps, "muted"]);

      const remaining = orders();
      await Promise.all(
        spaces.map(async ({ run }) => {
          for (const steps of remaining) await run(steps);
        }),
      );
    } finally {
      for (const { close } of spaces) await close();
      await pool.end();
    }
  }, 120_000);
});
