-- Marketing people (no login) and which shop each of them brought in.
CREATE TABLE "Marketer" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Marketer_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Marketer_phone_key" ON "Marketer"("phone");

CREATE TABLE "CustomerMarketer" (
  "userId" TEXT NOT NULL,
  "marketerId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerMarketer_pkey" PRIMARY KEY ("userId")
);
CREATE INDEX "CustomerMarketer_marketerId_idx" ON "CustomerMarketer"("marketerId");
ALTER TABLE "CustomerMarketer" ADD CONSTRAINT "CustomerMarketer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CustomerMarketer" ADD CONSTRAINT "CustomerMarketer_marketerId_fkey" FOREIGN KEY ("marketerId") REFERENCES "Marketer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
