-- CreateTable
CREATE TABLE "PendingOAuthRegistration" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PendingOAuthRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PendingOAuthRegistration_tokenHash_key" ON "PendingOAuthRegistration"("tokenHash");

-- CreateIndex
CREATE INDEX "PendingOAuthRegistration_expiresAt_idx" ON "PendingOAuthRegistration"("expiresAt");
