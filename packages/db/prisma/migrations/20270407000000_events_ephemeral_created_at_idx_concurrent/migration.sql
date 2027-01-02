-- Sole statement so events remains writable during index creation.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "events_ephemeral_createdAt_idx"
  ON events ("createdAt")
  WHERE type NOT IN ('thread.message.created', 'thread.message.updated');
