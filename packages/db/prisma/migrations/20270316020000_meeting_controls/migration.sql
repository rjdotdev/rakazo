ALTER TABLE "meeting_sessions"
  ADD COLUMN "speechChoice" TEXT,
  ADD COLUMN "cameraOff" BOOLEAN,
  ADD COLUMN "removedBookings" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "meeting_calendar_bookings" ADD COLUMN "largeMeeting" BOOLEAN NOT NULL DEFAULT false;
