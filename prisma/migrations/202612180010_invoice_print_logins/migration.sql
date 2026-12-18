-- Printed invoice settings + sign-in history (one device per account)

ALTER TABLE "AppSettings"
  ADD COLUMN "invoiceCompany" TEXT NOT NULL DEFAULT 'Medixo',
  ADD COLUMN "invoiceAddress" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "invoicePhone" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "invoiceEmail" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "customerSiteUrl" TEXT NOT NULL DEFAULT 'http://localhost:3000';

CREATE TYPE "LoginEndReason" AS ENUM ('LOGOUT', 'OTHER_DEVICE', 'PASSWORD_CHANGED');

CREATE TABLE "LoginEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "phone" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "failReason" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,
    "deviceId" TEXT,
    "deviceType" TEXT,
    "os" TEXT,
    "browser" TEXT,
    "tokenDigest" TEXT,
    "endedAt" TIMESTAMP(3),
    "endReason" "LoginEndReason",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LoginEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LoginEvent_tokenDigest_key" ON "LoginEvent"("tokenDigest");
CREATE INDEX "LoginEvent_userId_createdAt_idx" ON "LoginEvent"("userId", "createdAt");
CREATE INDEX "LoginEvent_createdAt_idx" ON "LoginEvent"("createdAt");
ALTER TABLE "LoginEvent" ADD CONSTRAINT "LoginEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
