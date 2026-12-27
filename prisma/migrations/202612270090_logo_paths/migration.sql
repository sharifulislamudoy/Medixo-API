-- The first logos pointed at a domain that is not our customer site. A path works on every domain:
-- the same files are in public/icons/companies of Medixo-BD and Medixo-Admin.
UPDATE "BrandLogo" SET "url" = REPLACE("url", 'https://medixo.vercel.app/icons/', '/icons/')
WHERE "url" LIKE 'https://medixo.vercel.app/icons/%';
