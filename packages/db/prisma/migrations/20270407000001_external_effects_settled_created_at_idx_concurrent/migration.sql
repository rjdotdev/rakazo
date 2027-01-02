-- Sole statement so external_effects remains writable during index creation.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "external_effects_settled_createdAt_idx"
  ON external_effects ("createdAt")
  WHERE status IN ('completed', 'failed', 'cancelled', 'denied', 'expired', 'runtime_checkpoint');
