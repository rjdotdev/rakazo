ALTER TABLE "meeting_sessions"
  ADD COLUMN "speechChoice" TEXT,
  ADD COLUMN "cameraOff" BOOLEAN,
  ADD COLUMN "bookedFor" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "bookedKey" TEXT;

ALTER TABLE "meeting_calendar_bookings" ADD COLUMN "largeMeeting" BOOLEAN NOT NULL DEFAULT false;

-- Meetings booked before this release start with a record for each of their calendar entries.
UPDATE "meeting_sessions" AS session
SET "bookedKey" = session."activeKey", "bookedFor" = booked.records
FROM (
  SELECT
    booking."sessionId",
    jsonb_object_agg(
      booking."connectionId" || ':' || booking."eventId",
      jsonb_build_object('with', (
        SELECT COALESCE(jsonb_agg(other."connectionId" || ':' || other."eventId"), '[]')
        FROM "meeting_calendar_bookings" AS other
        WHERE other."sessionId" = booking."sessionId"
          AND other."connectionId" <> booking."connectionId"
      ))
    ) AS records
  FROM "meeting_calendar_bookings" AS booking
  GROUP BY booking."sessionId"
) AS booked
WHERE session.id = booked."sessionId";
