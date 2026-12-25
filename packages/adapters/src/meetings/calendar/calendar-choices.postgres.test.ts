import { randomUUID } from "node:crypto";
import type { MeetingJoinRequest } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { createDb, createThreadEvents, runAsSystem, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { RecallCalendarEmulator } from "../../providers/meeting/recall/calendar-emulator.js";
import { changeMeetingControls } from "../meeting-controls.js";
import { MeetingCalendarService } from "./calendar-service.js";

const postgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

type Member = "A" | "B";
type Meeting = "P" | "Q";
/** One meeting in one member's calendar. */
type Copy = `${Member}${Meeting}`;
type Step = `${"book" | "skip" | "mute" | "allow"} ${Copy}` | `move ${Meeting}` | `sync ${Member}`;
type State = "muted" | "allowed" | "unanswered";
type Word = { state: State; by: Member; at: number; slot: number };
type Call = { id: string; slot: number; owner: Member; word?: Word; ever: Set<Copy> };

const COPIES: Copy[] = ["AP", "AQ", "BP", "BQ"];
/** Every order of this many steps is walked. The longer ones that once failed are written out. */
const STEPS = 4;
/** Spaces that walk them side by side, to keep this fast. */
const SPACES = 6;

/** The rules in calendar-choices.ts, told by what each calendar entry remembers. */
class Rules {
  readonly calls = new Map<string, Call>();
  readonly on = new Map<Copy, Call>();
  private readonly memory = new Map<Copy, Word>();
  private readonly latest = new Map<Copy, Call>();
  private readonly friends = new Map<Copy, Set<Copy>>();
  private clock = 0;

  choose(copy: Copy, state: State) {
    const call = this.on.get(copy)!;
    call.word = { state, by: call.owner, at: ++this.clock, slot: call.slot };
    this.remember(call);
    // Entries that already follow the meeting to a later call take a mute along.
    if (state === "muted")
      for (const later of [...this.calls.values()].slice(
        [...this.calls.values()].indexOf(call) + 1,
      ))
        if (
          [...this.on.values()].includes(later) &&
          [...later.ever].some((c) => call.ever.has(c))
        ) {
          later.word = { ...call.word, slot: later.slot };
          this.remember(later);
        }
  }

  /** `now` says where each meeting is, which a calendar knows only about its own entries. */
  book(copy: Copy, id: string, slot: number, now: Record<Meeting, number>) {
    const own = this.memory.get(copy);
    const friends = this.friends.get(copy) ?? new Set<Copy>();
    const friend = newest([...friends].map((other) => this.memory.get(other)));
    let word = own;
    if (friend && isLater(friend, own)) {
      if (friend.state === "muted") word = friend;
      else if (own?.state === "muted" && friend.slot === slot)
        word = { ...friend, state: "unanswered" };
    }
    let call = this.calls.get(id);
    if (!call) {
      call = { id, slot, owner: copy[0] as Member, ever: new Set() };
      const placeOf = (other: Copy) =>
        other[0] === copy[0] ? now[other[1] as Meeting] : this.latest.get(other)?.slot;
      const here = newest(
        [...this.calls.values()]
          .filter((past) => past.slot === slot && [...past.ever].some((c) => placeOf(c) === slot))
          .map((past) => past.word),
      );
      if (here?.state === "muted" && isLater(here, word)) word = here;
      call.word = word && { ...word, slot };
      if (call.word?.state === "allowed" && call.word.by !== call.owner)
        call.word.state = "unanswered";
    } else {
      const known = [...call.ever].some((other) => other === copy || friends.has(other));
      if (word?.state === "muted" && (!known || isLater(word, call.word)))
        call.word = { ...word, slot, at: Math.max(word.at, call.word?.at ?? 0) };
    }
    this.calls.set(id, call);
    call.ever.add(copy);
    this.on.set(copy, call);
    const latest = this.latest.get(copy);
    const order = [...this.calls.keys()];
    if (!latest || order.indexOf(latest.id) < order.indexOf(id)) this.latest.set(copy, call);
    for (const other of call.ever)
      if (other[0] !== copy[0]) {
        this.friends.set(copy, new Set([...(this.friends.get(copy) ?? []), other]));
        this.friends.set(other, new Set([...(this.friends.get(other) ?? []), copy]));
      }
    this.remember(call);
  }

  /** Another member who takes over a call has not allowed anything yet. */
  handOver(call: Call, owner: Member) {
    if (call.owner === owner) return;
    call.owner = owner;
    if (call.word?.state === "allowed") call.word = { ...call.word, state: "unanswered" };
    this.remember(call);
  }

  private remember(call: Call) {
    const { word } = call;
    if (!word) return;
    for (const copy of call.ever)
      if (this.on.get(copy) === call || this.latest.get(copy) === call || copy[0] === call.owner)
        if (!isLater(this.memory.get(copy), word)) this.memory.set(copy, word);
  }
}

const isLater = (word: Word | undefined, than: Word | undefined) =>
  Boolean(word && (!than || word.at > than.at));
const newest = (words: (Word | undefined)[]) =>
  words.reduce((best, word) => (word && !isLater(best, word) ? word : best), undefined);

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
    const slots: Record<Meeting, number> = { P: 0, Q: 0 };
    place("P", 0);
    place("Q", 0);
    const rules = new Rules();
    for (const [index, step] of steps.entries()) {
      const [action, target] = step.split(" ") as [string, string];
      const copy = target as Copy;
      const member = target[0] as Member;
      if (action === "move") {
        slots[target as Meeting] += 1;
        place(target as Meeting, slots[target as Meeting]);
        continue;
      }
      if (action === "mute" || action === "allow") {
        const call = rules.on.get(copy)!;
        const muted = action === "mute";
        await runAsTenant(owner(call.owner), () =>
          changeMeetingControls({ prisma, events }, owner(call.owner), call.id, {
            speech: muted ? "muted" : "external",
            cameraOff: muted,
          }),
        );
        rules.choose(copy, muted ? "muted" : "allowed");
      } else if (action === "sync") await service.sync(connections[member]);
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
      for (const entry of COPIES) {
        const id = bookings.find(({ eventId }) => eventId === ids[entry])?.sessionId;
        if (!id) rules.on.delete(entry);
        else if (rules.on.get(entry)?.id !== id)
          rules.book(entry, id, slots[entry[1] as Meeting], slots);
      }
      for (const session of sessions) {
        const call = rules.calls.get(session.id);
        if (call) rules.handOver(call, session.userId === users.A ? "A" : "B");
      }
      for (const call of new Set(rules.on.values())) {
        const session = sessions.find(({ id }) => id === call.id)!;
        const state = call.word?.state ?? "unanswered";
        expect(
          { speech: session.speechChoice, cameraOff: session.cameraOff },
          steps.slice(0, index + 1).join(", "),
        ).toEqual({
          speech: { muted: "muted", allowed: "external", unanswered: null }[state],
          cameraOff: state === "muted",
        });
      }
    }
    return rules;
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
        return rules.on.get(copy)?.word?.state ?? "unanswered";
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
      ] as const)
        expect([what, await ending(copy, steps)]).toEqual([what, state]);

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
