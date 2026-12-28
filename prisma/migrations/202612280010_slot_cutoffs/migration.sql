-- Until when a shop can order for that day's Morning / Evening delivery (minutes after midnight, Dhaka)
ALTER TABLE "SiteSettings" ADD COLUMN "morningCutoffMinutes" INTEGER NOT NULL DEFAULT 360,
ADD COLUMN "eveningCutoffMinutes" INTEGER NOT NULL DEFAULT 720;
