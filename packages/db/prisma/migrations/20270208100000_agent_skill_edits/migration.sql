CREATE TABLE "agent_skill_edits" (
  "id" TEXT NOT NULL,
  "skillId" TEXT NOT NULL,
  "editor" TEXT NOT NULL DEFAULT 'user',
  "contentBefore" TEXT NOT NULL,
  "contentAfter" TEXT NOT NULL,
  "undone" BOOLEAN NOT NULL DEFAULT false,
  "seq" SERIAL NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "agent_skill_edits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "agent_skill_edits_skillId_fkey" FOREIGN KEY ("skillId")
    REFERENCES "agent_skills"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "agent_skill_edits_skillId_seq_idx" ON "agent_skill_edits"("skillId", "seq");

ALTER TABLE "agent_skill_edits" ENABLE ROW LEVEL SECURITY;
CREATE POLICY agent_skill_edits_tenant ON "agent_skill_edits"
  USING (EXISTS (SELECT 1 FROM "agent_skills" s WHERE s."id" = "skillId"));
CREATE POLICY agent_skill_edits_system ON "agent_skill_edits"
  USING ((SELECT app_rls_bypass()));
