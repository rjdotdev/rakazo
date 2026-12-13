CREATE TABLE "thread_cart_items" (
    "id" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "store" TEXT,
    "price" TEXT,
    "image" TEXT,
    "href" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "checkoutStatus" TEXT NOT NULL DEFAULT 'idle',
    "checkoutId" TEXT,
    "checkoutStartedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "paidCheckoutId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '14 days'),
    "addedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "thread_cart_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "thread_cart_items_spaceId_fkey" FOREIGN KEY ("spaceId")
        REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "thread_cart_items_threadId_fkey" FOREIGN KEY ("threadId")
        REFERENCES "threads"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "thread_cart_items_threadId_itemKey_key" ON "thread_cart_items"("threadId", "itemKey");
CREATE INDEX "thread_cart_items_threadId_createdAt_idx" ON "thread_cart_items"("threadId", "createdAt");
CREATE INDEX "thread_cart_items_threadId_expiresAt_idx" ON "thread_cart_items"("threadId", "expiresAt");
CREATE INDEX "thread_cart_items_spaceId_idx" ON "thread_cart_items"("spaceId");

ALTER TABLE "thread_cart_items" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "thread_cart_items_tenant" ON "thread_cart_items"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "thread_cart_items_system" ON "thread_cart_items"
    USING ((SELECT app_rls_bypass()));
