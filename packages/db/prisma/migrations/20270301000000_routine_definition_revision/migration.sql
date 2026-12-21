-- Additive: the previous release never reads or writes these columns.
ALTER TABLE "routines" ADD COLUMN "definitionRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "runs" ADD COLUMN "routineDefinitionRevision" INTEGER;

-- Bump the revision whenever the routine's executable definition changes, regardless of writer.
CREATE OR REPLACE FUNCTION bump_routine_definition_revision() RETURNS trigger
LANGUAGE plpgsql AS $bump$
BEGIN
  IF NEW.prompt IS DISTINCT FROM OLD.prompt
     OR NEW.crons IS DISTINCT FROM OLD.crons
     OR NEW.timezone IS DISTINCT FROM OLD.timezone
     OR NEW."inChat" IS DISTINCT FROM OLD."inChat"
     OR NEW."rememberItems" IS DISTINCT FROM OLD."rememberItems"
     OR NEW."computerPromptHash" IS DISTINCT FROM OLD."computerPromptHash"
     OR NEW."webhookEnabled" IS DISTINCT FROM OLD."webhookEnabled"
     OR NEW."githubEnabled" IS DISTINCT FROM OLD."githubEnabled"
     OR NEW."messageProvider" IS DISTINCT FROM OLD."messageProvider"
     OR NEW."emailSenders" IS DISTINCT FROM OLD."emailSenders"
     OR NEW."eventFilters" IS DISTINCT FROM OLD."eventFilters"
     OR NEW."spaceEvents" IS DISTINCT FROM OLD."spaceEvents"
     OR NEW."modelProvider" IS DISTINCT FROM OLD."modelProvider"
     OR NEW."modelId" IS DISTINCT FROM OLD."modelId"
     OR NEW."thinkingLevel" IS DISTINCT FROM OLD."thinkingLevel"
     OR NEW.watch IS DISTINCT FROM OLD.watch
     OR NEW."endsAt" IS DISTINCT FROM OLD."endsAt" THEN
    NEW."definitionRevision" := OLD."definitionRevision" + 1;
  END IF;
  RETURN NEW;
END;
$bump$;
DROP TRIGGER IF EXISTS routines_bump_definition_revision ON routines;
DROP TRIGGER IF EXISTS routines_revision_bump ON routines;
-- Named to sort after routines_clear_* triggers so clears to computerPromptHash or rememberItems bump too.
CREATE TRIGGER routines_revision_bump BEFORE UPDATE ON routines
FOR EACH ROW EXECUTE FUNCTION bump_routine_definition_revision();

-- Snapshot the routine's current revision on every fresh routine run insert. Retries inherit
-- their source run's revision (including NULL) so an old task is never stamped with a newer edit.
CREATE OR REPLACE FUNCTION snapshot_run_routine_definition_revision() RETURNS trigger
LANGUAGE plpgsql AS $snap$
BEGIN
  IF NEW.trigger = 'routine'
     AND NEW."routineId" IS NOT NULL
     AND NEW."routineDefinitionRevision" IS NULL THEN
    IF NEW."retryOfRunId" IS NOT NULL THEN
      SELECT prev."routineDefinitionRevision" INTO NEW."routineDefinitionRevision"
      FROM runs prev
      WHERE prev.id = NEW."retryOfRunId" AND prev."spaceId" = NEW."spaceId";
    ELSE
      SELECT r."definitionRevision" INTO NEW."routineDefinitionRevision"
      FROM routines r
      WHERE r.id = NEW."routineId" AND r."spaceId" = NEW."spaceId";
    END IF;
  END IF;
  RETURN NEW;
END;
$snap$;
DROP TRIGGER IF EXISTS runs_snapshot_routine_definition_revision ON runs;
CREATE TRIGGER runs_snapshot_routine_definition_revision BEFORE INSERT ON runs
FOR EACH ROW EXECUTE FUNCTION snapshot_run_routine_definition_revision();
