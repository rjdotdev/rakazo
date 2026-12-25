import type { MeetingCalendarEvent } from "@rakazo/adapter-kit";
import type { Prisma } from "@rakazo/db";
import { keptMeetingControls } from "../meeting-controls.js";
import { calendarLink, meetingBookingKey } from "./calendar-rules.js";

/**
 * How a meeting's mute, hidden camera and leave to speak reach its next booking:
 *
 * 1. An event booked again gets the newest choice made for it. A later choice replaces an earlier
 *    one, also when another member who shared a booking of the event made it.
 * 2. Leave to speak stays with its own event and the owner who gave it.
 * 3. A different event at the same link and time gets only a mute or a hidden camera, and only
 *    while that is the last word there and its meeting has not moved away.
 * 4. A choice is applied once: it never replaces a later one.
 *
 * Calendars name the same meeting differently, so events of two members that shared a booking may
 * still be two meetings. Away from the link and time where another member spoke last, that word can
 * therefore only silence the bot.
 *
 * Each session keeps what this needs: `bookedEvents`, `bookedKey` (link and time), and when each
 * choice was made.
 */
const remembered = {
  id: true,
  userId: true,
  createdAt: true,
  bookedEvents: true,
  bookedKey: true,
  speechChoice: true,
  speechChosenAt: true,
  cameraOff: true,
  cameraChosenAt: true,
} satisfies Prisma.MeetingSessionSelect;
type Session = Prisma.MeetingSessionGetPayload<{ select: typeof remembered }>;
type Word = { session: Session; at: Date };
type Control = { silent: (session: Session) => boolean; at: (session: Session) => Date | null };

const speech: Control = {
  silent: ({ speechChoice }) => speechChoice === "muted",
  at: (session) =>
    session.speechChosenAt ??
    (keptMeetingControls(session, session.userId).speechChoice ? session.createdAt : null),
};
const camera: Control = {
  silent: ({ cameraOff }) => Boolean(cameraOff),
  at: (session) => session.cameraChosenAt ?? (session.cameraOff ? session.createdAt : null),
};

const bookedEvent = (connectionId: string, eventId: string) => `${connectionId}:${eventId}`;

const newestFirst = (a: Word, b: Word) =>
  b.at.getTime() - a.at.getTime() || b.session.createdAt.getTime() - a.session.createdAt.getTime();

function lastWord(sessions: Session[], { at }: Control): Word | undefined {
  return sessions
    .flatMap((session) => {
      const chosenAt = at(session);
      return chosenAt ? [{ session, at: chosenAt }] : [];
    })
    .sort(newestFirst)[0];
}

type Sources = {
  key: string;
  /** Sessions that booked this event, with choices that count as its own. */
  own: Session[];
  /** Sessions of the other members' events that once shared one with it. */
  shared: Session[];
  /** Sessions at the same link and time whose meeting is still there. */
  slot: Session[];
};

function settle(control: Control, { key, own, shared, slot }: Sources) {
  const mine = lastWord(own, control);
  const later = [lastWord(shared, control), lastWord(slot, control)]
    .filter((word): word is Word => Boolean(word && (!mine || newestFirst(word, mine) < 0)))
    .sort(newestFirst);
  const silenced = later.find(({ session }) => control.silent(session));
  if (silenced) return { silent: true, at: silenced.at };
  if (!mine) return;
  const undone = later.find(
    ({ session }) => session.bookedKey === key && shared.some(({ id }) => id === session.id),
  );
  return {
    silent: control.silent(mine.session) && !undone,
    at: (undone ?? mine).at,
    from: mine.session,
  };
}

/** Records an event of a session that an earlier release may have booked. */
export async function rememberBooking(
  db: Prisma.TransactionClient,
  connectionId: string,
  { sessionId, eventId }: { sessionId: string; eventId: string },
) {
  const booked = bookedEvent(connectionId, eventId);
  await db.$executeRaw`
    UPDATE meeting_sessions
    SET "bookedEvents" = array_append("bookedEvents", ${booked}),
        "bookedKey" = COALESCE("activeKey", "bookedKey")
    WHERE id = ${sessionId} AND NOT ${booked} = ANY("bookedEvents")
  `;
}

/** Sessions at this link and time, without those whose events are all known to be elsewhere now. */
async function stillThere(
  tx: Prisma.TransactionClient,
  connectionId: string,
  key: string,
  sessions: Session[],
  listed: { id: string; key: string | undefined }[],
) {
  const events = sessions.flatMap(({ bookedEvents }) => bookedEvents);
  if (!events.length) return [];
  const bookings = await tx.meetingSession.findMany({
    where: { bookedEvents: { hasSome: events } },
    orderBy: { createdAt: "asc" },
    select: { bookedEvents: true, bookedKey: true },
  });
  const place = new Map(
    bookings.flatMap(({ bookedEvents, bookedKey }) =>
      bookedEvents.map((event) => [event, bookedKey] as const),
    ),
  );
  for (const event of listed)
    if (event.key) place.set(bookedEvent(connectionId, event.id), event.key);
  return sessions.filter(({ bookedEvents }) =>
    bookedEvents.some((event) => place.get(event) === key),
  );
}

/**
 * Records that an event is booked on the `existing` session and applies the choices it brings along,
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
  const booked = bookedEvent(connection.id, eventId);
  const scope = { spaceId: connection.spaceId, botId };
  const bookings = await tx.meetingSession.findMany({
    where: { ...scope, bookedEvents: { has: booked } },
    select: { bookedEvents: true },
  });
  // Two events of one calendar are certainly two meetings.
  const partners = bookings
    .flatMap(({ bookedEvents }) => bookedEvents)
    .filter((event) => !event.startsWith(bookedEvent(connection.id, "")));
  const related = [booked, ...partners];
  const where = {
    ...scope,
    OR: [{ bookedEvents: { hasSome: related } }, { bookedKey: key }],
  };
  const found = await tx.meetingSession.findMany({ where, select: { id: true } });
  // A change made meanwhile either commits first or finds this booking and passes itself on.
  await tx.$queryRaw`
    SELECT id FROM meeting_sessions
    WHERE id = ANY(${[...found.map(({ id }) => id), ...(existing ? [existing.id] : [])]})
    ORDER BY id FOR UPDATE
  `;
  const sessions = await tx.meetingSession.findMany({ where, select: remembered });
  const others = sessions.filter(({ id }) => id !== existing?.id);
  const [latest, ...earlier] = others
    .filter(({ bookedEvents }) => bookedEvents.includes(booked))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  // Once this event has left a session, another member's later choice there is not its own.
  const own = latest
    ? [latest, ...earlier.filter(({ userId }) => userId === connection.userId)]
    : [];
  const listed = events.map((event) => {
    const link = calendarLink(event);
    return {
      id: event.id,
      key: link
        ? meetingBookingKey(connection.spaceId, botId, link.key, event.startsAt)
        : undefined,
    };
  });
  const sources: Sources = {
    key,
    own,
    shared: others.filter(
      (session) =>
        !own.includes(session) && session.bookedEvents.some((event) => partners.includes(event)),
    ),
    slot: existing
      ? []
      : await stillThere(
          tx,
          connection.id,
          key,
          others.filter(({ bookedKey }) => bookedKey === key),
          listed,
        ),
  };
  const spoken = settle(speech, sources);
  const shown = settle(camera, sources);
  if (!existing) {
    const kept = spoken?.from && keptMeetingControls(spoken.from, connection.userId).speechChoice;
    return {
      bookedEvents: [booked],
      bookedKey: key,
      speechChoice: spoken?.silent ? "muted" : kept === "muted" ? null : kept,
      speechChosenAt: spoken?.at,
      cameraOff: Boolean(shown?.silent),
      cameraChosenAt: shown?.at,
    };
  }

  // Joining a call never makes its bot speak. A mute is new to a call without this meeting, and
  // otherwise counts only when it is later than the last choice there.
  const current = await tx.meetingSession.findUniqueOrThrow({
    where: { id: existing.id },
    select: remembered,
  });
  const known = current.bookedEvents.some((event) => related.includes(event));
  const silences = (control: Control, word: ReturnType<typeof settle>) => {
    const last = control.at(current);
    if (!word?.silent || (known && last && last >= word.at)) return;
    return last && last > word.at ? last : word.at;
  };
  const mutedAt = silences(speech, spoken);
  const hiddenAt = silences(camera, shown);
  await tx.meetingSession.update({
    where: { id: existing.id },
    data: {
      ...(mutedAt && { speechChoice: "muted", speechChosenAt: mutedAt }),
      ...(hiddenAt && { cameraOff: true, cameraChosenAt: hiddenAt }),
      bookedKey: key,
      ...(!current.bookedEvents.includes(booked) && { bookedEvents: { push: booked } }),
    },
  });
}
