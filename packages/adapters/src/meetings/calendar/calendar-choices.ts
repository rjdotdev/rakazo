import type { MeetingCalendarEvent } from "@rakazo/adapter-kit";
import type { MeetingControlChange } from "@rakazo/contracts";
import { MeetingAudienceSchema } from "@rakazo/contracts";
import { Prisma } from "@rakazo/db";
import { z } from "zod";
import { calendarLink, meetingBookingKey, pendingRemovalDigest } from "./calendar-rules.js";

/**
 * How a meeting's mute, hidden camera and leave to speak reach its next booking.
 *
 * Every calendar entry has one record of the last choice made for it, on the session it was last
 * booked on (`MeetingSession.bookedFor`). Only `carryChoices` puts a record on a session, and it
 * takes it from the last one. An entry is in a call once its record is there: a server of the
 * previous release books without it, and a pick is attached to a call before it is booked.
 *
 * 1. A choice counts for every entry in that call. A mute also counts for the entries that once
 *    shared a call with one of them, wherever they are booked now. An entry that is leaving the call
 *    hears only the mute.
 * 2. When an entry is booked, a later last word at the same link and time counts too: a mute from
 *    any entry, an unmute only from one that once shared a call with it.
 * 3. Leave to speak stays with its own entry and with the owner who gave it.
 * 4. Joining a call never makes its bot speak. A muted entry mutes the call it joins.
 *
 * Calendars name the same meeting differently, so entries of two members that shared a call may
 * still be two meetings. Away from its link and time, another member's word can only silence.
 */
const WordSchema = z.object({
  silent: z.boolean(),
  /** Whom the owner in `by` lets the bot speak to. */
  audience: MeetingAudienceSchema.optional(),
  by: z.string(),
  at: z.number(),
});
const RecordSchema = z.object({
  speech: WordSchema.optional(),
  camera: WordSchema.optional(),
  /** Entries of other calendars that once shared a call with this one. */
  with: z.array(z.string()),
});
const SessionSchema = z.object({
  id: z.string(),
  activeKey: z.string().nullable(),
  bookedKey: z.string().nullable(),
  bookedFor: z.record(z.string(), RecordSchema),
  open: z.boolean(),
});
type Word = z.infer<typeof WordSchema>;
type Words = { speech?: Word; camera?: Word };
type Session = z.infer<typeof SessionSchema>;
type Scope = { spaceId: string; botId: string };

const entryId = (connectionId: string, eventId: string) => `${connectionId}:${eventId}`;
const sameCalendar = (one: string, other: string) =>
  one.split(":", 1)[0] === other.split(":", 1)[0];

const silentOnly = ({ speech, camera }: Words): Words => ({
  ...(speech?.silent && { speech }),
  ...(camera?.silent && { camera }),
});

async function lockSessions(
  tx: Prisma.TransactionClient,
  { spaceId, botId }: Scope,
  which: Prisma.Sql,
) {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT id, "activeKey", "bookedKey", "bookedFor", "closedAt" IS NULL AS open
    FROM meeting_sessions
    WHERE "spaceId" = ${spaceId} AND "botId" = ${botId} AND (${which})
    ORDER BY id FOR UPDATE
  `;
  return z.array(SessionSchema).parse(rows);
}

const recordsOf = (entries: string[]) => Prisma.sql`"bookedFor" ?| ${entries}::text[]`;

function save(tx: Prisma.TransactionClient, session: Session, silenced: Words = {}) {
  return tx.meetingSession.update({
    where: { id: session.id },
    data: {
      bookedKey: session.activeKey ?? session.bookedKey,
      bookedFor: session.bookedFor,
      ...(silenced.speech && { speechChoice: "muted" }),
      ...(silenced.camera && { cameraOff: true }),
    },
  });
}

/** Every booking of a call. One that was skipped or waits for its removal is `leaving`. */
async function bookingsOf(tx: Prisma.TransactionClient, sessionId: string) {
  const bookings = await tx.meetingCalendarBooking.findMany({
    where: { sessionId },
    include: { connection: { select: { userId: true } } },
  });
  return bookings.map(({ withdrawn, configDigest, connectionId, eventId, connection }) => ({
    entry: entryId(connectionId, eventId),
    leaving: withdrawn || configDigest === pendingRemovalDigest,
    eventId,
    connection: { id: connectionId, userId: connection.userId },
  }));
}

async function entriesIn(tx: Prisma.TransactionClient, session: Session) {
  const here = (await bookingsOf(tx, session.id)).filter(({ entry }) => session.bookedFor[entry]);
  return {
    all: here.map(({ entry }) => entry),
    staying: here.flatMap(({ entry, leaving }) => (leaving ? [] : entry)),
  };
}

/** An entry's last choices, once they have reached the session it is booked on. */
export function choicesOf(bookedFor: unknown, connectionId: string, eventId: string) {
  return SessionSchema.shape.bookedFor.parse(bookedFor ?? {})[entryId(connectionId, eventId)];
}

function link(session: Session, entry: string, others: string[]) {
  const record = session.bookedFor[entry];
  const shared = others.filter((other) => !sameCalendar(entry, other));
  session.bookedFor[entry] = {
    ...record,
    with: [...new Set([...(record?.with ?? []), ...shared])],
  };
}

function tell(session: Session, entries: string[], words: Words) {
  for (const entry of entries) {
    const record = session.bookedFor[entry];
    if (record) Object.assign(record, words);
  }
}

/** Brings the choices of entries that are booked on this session but whose record is not here yet. */
export async function bringChoices(tx: Prisma.TransactionClient, spaceId: string, id: string) {
  await tx.$queryRaw`SELECT id FROM meeting_sessions WHERE id = ${id} FOR UPDATE`;
  const { botId, activeKey, bookedFor } = await tx.meetingSession.findUniqueOrThrow({
    where: { id },
    select: { botId: true, activeKey: true, bookedFor: true },
  });
  for (const { leaving, eventId, connection } of await bookingsOf(tx, id)) {
    if (leaving || choicesOf(bookedFor, connection.id, eventId)) continue;
    const place = { botId, eventId, key: activeKey ?? "" };
    await carryChoices(tx, { ...connection, spaceId }, place, { id });
  }
}

/** Records what a session's owner chose, and passes a mute on to where its meeting is now. */
export async function recordChoice(
  tx: Prisma.TransactionClient,
  { spaceId, userId }: { spaceId: string; userId: string },
  id: string,
  { speech, cameraOff }: MeetingControlChange,
) {
  const { botId } = await tx.meetingSession.findUniqueOrThrow({
    where: { id },
    select: { botId: true },
  });
  const scope = { spaceId, botId };
  const [session] = await lockSessions(tx, scope, Prisma.sql`id = ${id}`);
  if (!session) return;
  const { all, staying } = await entriesIn(tx, session);
  // A pasted link has no calendar entry and is never booked again.
  if (!all.length) return;
  const said = { by: userId, at: Date.now() };
  const audience = speech === "muted" ? undefined : speech;
  const words: Words = {
    ...(speech && { speech: { ...said, silent: !audience, audience } }),
    ...(cameraOff !== undefined && { camera: { ...said, silent: cameraOff } }),
  };
  const silent = silentOnly(words);
  const sharers = staying.flatMap((entry) => session.bookedFor[entry]?.with ?? []);
  tell(session, [...all, ...sharers], silent);
  tell(session, staying, words);
  await save(tx, session);
  if (!Object.keys(silent).length || !sharers.length) return;
  for (const other of await lockSessions(tx, scope, recordsOf(sharers))) {
    if (other.id === id) continue;
    const there = await entriesIn(tx, other);
    const live = other.open && there.staying.some((entry) => sharers.includes(entry));
    tell(other, live ? [...there.all, ...sharers] : sharers, silent);
    await save(tx, other, live ? silent : {});
  }
}

/**
 * Moves an entry's record to the `existing` session it joins and silences that call if it has to,
 * or returns both for a session that is still to be created.
 */
export async function carryChoices(
  tx: Prisma.TransactionClient,
  connection: { id: string; spaceId: string; userId: string },
  {
    botId,
    eventId,
    key,
    events = [],
  }: { botId: string; eventId: string; key: string; events?: readonly MeetingCalendarEvent[] },
  existing?: { id: string },
) {
  const { spaceId, userId } = connection;
  const entry = entryId(connection.id, eventId);
  const sessions = await lockSessions(
    tx,
    { spaceId, botId },
    Prisma.sql`${recordsOf([entry])} OR "bookedKey" = ${key} OR id = ${existing?.id ?? null}`,
  );
  const last = sessions.find(({ bookedFor }) => bookedFor[entry]);
  const own = last?.bookedFor[entry];
  const call = sessions.find(({ id }) => id === existing?.id);
  const booked = call ? (await entriesIn(tx, call)).all : [];
  // One of this calendar's events can be listed at another time by now without being booked there.
  const moved = events
    .filter((event) => {
      const link = calendarLink(event);
      return link && meetingBookingKey(spaceId, botId, link.key, event.startsAt) !== key;
    })
    .map((event) => entryId(connection.id, event.id));
  const here = call
    ? booked.map((other) => [other, call.bookedFor[other]] as const)
    : sessions
        .filter(({ bookedKey }) => bookedKey === key)
        .flatMap(({ bookedFor }) => Object.entries(bookedFor))
        .filter(([other]) => !moved.includes(other));
  const settle = (control: keyof Words): Word | undefined => {
    const mine = own?.[control];
    const [latest] = here
      .flatMap(([other, record]) => {
        const word = other === entry ? undefined : record?.[control];
        return word ? [{ word, shared: Boolean(own?.with.includes(other)) }] : [];
      })
      .sort((a, b) => b.word.at - a.word.at || Number(b.shared) - Number(a.shared));
    if (!latest) return mine;
    const { word, shared } = latest;
    if (word.silent && call) return word;
    if (mine && mine.at >= word.at) return mine;
    if (word.silent) return word;
    return mine?.silent && shared ? { silent: false, by: word.by, at: word.at } : mine;
  };
  const words: Words = { speech: settle("speech"), camera: settle("camera") };
  const others = Object.keys(call?.bookedFor ?? {});
  if (last && last !== call) {
    delete last.bookedFor[entry];
    await save(tx, last);
  }
  if (call) {
    call.bookedFor[entry] = { ...words, with: own?.with ?? [] };
    link(call, entry, others);
    for (const other of others) link(call, other, [entry]);
    const silent = silentOnly(words);
    tell(call, booked, silent);
    await save(tx, call, silent);
    return;
  }
  const { speech, camera } = words;
  return {
    bookedKey: key,
    bookedFor: { [entry]: { ...words, with: own?.with ?? [] } },
    speechChoice: speech?.silent ? "muted" : speech?.by === userId ? speech.audience : null,
    cameraOff: Boolean(camera?.silent),
  };
}
