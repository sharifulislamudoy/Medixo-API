-- Smart reorder: reminder notifications + on/off switch
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'REORDER_REMINDER';
ALTER TABLE "AppSettings" ADD COLUMN "reorderReminders" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS "Notification_userId_type_createdAt_idx" ON "Notification"("userId", "type", "createdAt");
