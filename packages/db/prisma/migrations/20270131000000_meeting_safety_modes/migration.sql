-- Additive: the previous release never reads these columns, and rows it writes leave them null.
SET LOCAL lock_timeout = '5s';
ALTER TABLE "bots" ADD COLUMN IF NOT EXISTS "meetingSafety" JSONB;
ALTER TABLE "meeting_sessions" ADD COLUMN IF NOT EXISTS "safety" JSONB;
ALTER TABLE "meeting_calendar_rules" ADD COLUMN IF NOT EXISTS "safety" JSONB;
ALTER TABLE "meeting_calendar_bookings" ADD COLUMN IF NOT EXISTS "safety" JSONB;
