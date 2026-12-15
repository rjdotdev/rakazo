-- Additive: the previous release never reads this table or column.
CREATE TABLE "trusted_ca_certificates" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "pem" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trusted_ca_certificates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trusted_ca_certificates_userId_fingerprint_key" ON "trusted_ca_certificates"("userId", "fingerprint");

ALTER TABLE "trusted_ca_certificates" ADD CONSTRAINT "trusted_ca_certificates_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "trusted_ca_certificates" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "trusted_ca_certificates_tenant" ON "trusted_ca_certificates"
    USING ("userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY "trusted_ca_certificates_system" ON "trusted_ca_certificates"
    USING ((SELECT app_rls_bypass()));

ALTER TABLE "computers" ADD COLUMN "trustedCaSyncedAt" TIMESTAMP(3);
