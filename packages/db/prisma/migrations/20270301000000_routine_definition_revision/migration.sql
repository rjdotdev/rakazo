-- Additive: the previous release never reads or writes these columns.
ALTER TABLE "routines" ADD COLUMN "definitionRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "runs" ADD COLUMN "routineDefinitionRevision" INTEGER;

-- Bump the revision whenever the routine's executable definition changes, regardless of writer.
CREATE OR REPLACE FUNCTION bump_routine_definition_revision() RETURNS trigger
LANGUAGE plpgsql AS $bump$
BEGIN
  IF NEW.prompt IS DISTINCT FROM OLD.prompt
     OR NEW.watch IS DISTINCT FROM OLD.watch
     OR NEW."modelProvider" IS DISTINCT FROM OLD."modelProvider"
     OR NEW."modelId" IS DISTINCT FROM OLD."modelId"
     OR NEW."thinkingLevel" IS DISTINCT FROM OLD."thinkingLevel"
     OR NEW.timezone IS DISTINCT FROM OLD.timezone
     OR NEW."eventFilters" IS DISTINCT FROM OLD."eventFilters"
     OR NEW."inChat" IS DISTINCT FROM OLD."inChat" THEN
    NEW."definitionRevision" := OLD."definitionRevision" + 1;
  END IF;
  RETURN NEW;
END;
$bump$;
DROP TRIGGER IF EXISTS routines_bump_definition_revision ON routines;
CREATE TRIGGER routines_bump_definition_revision BEFORE UPDATE ON routines
FOR EACH ROW EXECUTE FUNCTION bump_routine_definition_revision();

-- Snapshot the routine's current revision on every routine run insert unless the caller copied one
-- (for example, a retry of an earlier failed run).
CREATE OR REPLACE FUNCTION snapshot_run_routine_definition_revision() RETURNS trigger
LANGUAGE plpgsql AS $snap$
BEGIN
  IF NEW.trigger = 'routine'
     AND NEW."routineId" IS NOT NULL
     AND NEW."routineDefinitionRevision" IS NULL THEN
    SELECT r."definitionRevision" INTO NEW."routineDefinitionRevision"
    FROM routines r
    WHERE r.id = NEW."routineId" AND r."spaceId" = NEW."spaceId";
  END IF;
  RETURN NEW;
END;
$snap$;
DROP TRIGGER IF EXISTS runs_snapshot_routine_definition_revision ON runs;
CREATE TRIGGER runs_snapshot_routine_definition_revision BEFORE INSERT ON runs
FOR EACH ROW EXECUTE FUNCTION snapshot_run_routine_definition_revision();
