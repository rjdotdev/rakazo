ALTER TABLE "meeting_sessions"
  ADD COLUMN "speechChoice" TEXT,
  ADD COLUMN "speechChosenAt" TIMESTAMP(3),
  ADD COLUMN "cameraOff" BOOLEAN,
  ADD COLUMN "cameraChosenAt" TIMESTAMP(3),
  ADD COLUMN "bookedEvents" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "bookedKey" TEXT;

ALTER TABLE "meeting_calendar_bookings" ADD COLUMN "largeMeeting" BOOLEAN NOT NULL DEFAULT false;
