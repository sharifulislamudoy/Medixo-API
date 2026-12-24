-- Shop locations (GPS pins), their history, delivery men's suggestions, and delivery men's last position.
ALTER TABLE "User" ADD COLUMN "shopLat" DOUBLE PRECISION;
ALTER TABLE "User" ADD COLUMN "shopLng" DOUBLE PRECISION;
ALTER TABLE "User" ADD COLUMN "shopLocationAccuracy" DOUBLE PRECISION;
ALTER TABLE "User" ADD COLUMN "shopLocationAt" TIMESTAMP(3);

CREATE TABLE "ShopLocationChange" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "lat" DOUBLE PRECISION NOT NULL,
  "lng" DOUBLE PRECISION NOT NULL,
  "accuracy" DOUBLE PRECISION,
  "oldLat" DOUBLE PRECISION,
  "oldLng" DOUBLE PRECISION,
  "source" TEXT NOT NULL,
  "changedById" TEXT,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShopLocationChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ShopLocationChange_userId_createdAt_idx" ON "ShopLocationChange"("userId", "createdAt");
ALTER TABLE "ShopLocationChange" ADD CONSTRAINT "ShopLocationChange_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "LocationRequest" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "riderId" TEXT NOT NULL,
  "lat" DOUBLE PRECISION NOT NULL,
  "lng" DOUBLE PRECISION NOT NULL,
  "accuracy" DOUBLE PRECISION,
  "note" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "decidedById" TEXT,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LocationRequest_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LocationRequest_status_createdAt_idx" ON "LocationRequest"("status", "createdAt");
ALTER TABLE "LocationRequest" ADD CONSTRAINT "LocationRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "RiderLocation" (
  "riderId" TEXT NOT NULL,
  "lat" DOUBLE PRECISION NOT NULL,
  "lng" DOUBLE PRECISION NOT NULL,
  "accuracy" DOUBLE PRECISION,
  "heading" DOUBLE PRECISION,
  "speed" DOUBLE PRECISION,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RiderLocation_pkey" PRIMARY KEY ("riderId")
);
ALTER TABLE "RiderLocation" ADD CONSTRAINT "RiderLocation_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
