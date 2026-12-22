-- Additive: the previous release ignores both tables.
CREATE TABLE "teammate_requests" (
  "id" TEXT PRIMARY KEY,
  "requestId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "recipient" TEXT NOT NULL,
  "recipientName" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "threadId" TEXT NOT NULL REFERENCES "threads"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "identityId" TEXT,
  "message" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reason" TEXT,
  "handle" TEXT,
  "reply" TEXT,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "summarizedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "teammate_requests_requestId_recipient_key" ON "teammate_requests"("requestId", "recipient");
CREATE INDEX "teammate_requests_provider_workspaceId_recipient_createdAt_idx" ON "teammate_requests"("provider", "workspaceId", "recipient", "createdAt");
CREATE INDEX "teammate_requests_userId_createdAt_idx" ON "teammate_requests"("userId", "createdAt");
CREATE INDEX "teammate_requests_spaceId_idx" ON "teammate_requests"("spaceId");
CREATE INDEX "teammate_requests_botId_idx" ON "teammate_requests"("botId");
CREATE INDEX "teammate_requests_threadId_idx" ON "teammate_requests"("threadId");

CREATE TABLE "teammate_opt_outs" (
  "provider" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "teammate_opt_outs_pkey" PRIMARY KEY ("provider", "workspaceId", "address")
);

ALTER TABLE "teammate_requests" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "teammate_requests_tenant" ON "teammate_requests" USING (
  "spaceId" = NULLIF(current_setting('app.space_id', true), '') AND
  "userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY "teammate_requests_system" ON "teammate_requests" USING ((SELECT app_rls_bypass()));
ALTER TABLE "teammate_opt_outs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "teammate_opt_outs_system" ON "teammate_opt_outs" USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "teammate_requests", "teammate_opt_outs" TO rakazo_app;
  END IF;
END $$;
