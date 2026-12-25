ALTER TABLE "meeting_sessions"
  ADD COLUMN "speechChoice" TEXT,
  ADD COLUMN "cameraOff" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "movedEventId" TEXT;

ALTER TABLE "meeting_calendar_bookings" ADD COLUMN "largeMeeting" BOOLEAN NOT NULL DEFAULT false;
