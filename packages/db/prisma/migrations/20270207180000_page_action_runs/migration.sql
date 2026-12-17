CREATE TABLE "page_action_runs" (
    "id" TEXT PRIMARY KEY,
    "pageId" TEXT NOT NULL REFERENCES "pages"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "userId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "consent" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "request" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "page_action_runs_pageId_digest_status_idx" ON "page_action_runs"("pageId", "digest", "status");
ALTER TABLE "page_action_runs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY page_action_runs_system ON "page_action_runs" USING ((SELECT app_rls_bypass()));
