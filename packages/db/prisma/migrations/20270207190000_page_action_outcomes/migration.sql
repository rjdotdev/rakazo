ALTER TABLE "page_action_runs" ADD COLUMN "actionId" TEXT,
    ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX "page_action_runs_pageId_version_actionId_createdAt_idx"
    ON "page_action_runs" ("pageId", "version", "actionId", "createdAt" DESC);
