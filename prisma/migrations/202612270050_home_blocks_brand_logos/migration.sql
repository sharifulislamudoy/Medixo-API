-- Customer home page: settings of the built-in sections, and manufacturer logos. New tables only.
CREATE TABLE "HomeBlock" (
  "key" TEXT NOT NULL,
  "isVisible" BOOLEAN NOT NULL DEFAULT true,
  "mode" TEXT NOT NULL DEFAULT 'AUTO',
  "minDiscount" DOUBLE PRECISION,
  "productIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "HomeBlock_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "BrandLogo" (
  "brandId" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BrandLogo_pkey" PRIMARY KEY ("brandId")
);
ALTER TABLE "BrandLogo" ADD CONSTRAINT "BrandLogo_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- First logos: files in Medixo-BD public/icons/companies. Changed later in Admin > Manufacturer logos.
INSERT INTO "BrandLogo" ("brandId", "url", "updatedAt")
SELECT b."id", 'https://medixo.vercel.app/icons/companies/' || v.file || '.png', CURRENT_TIMESTAMP
FROM "Brand" b JOIN (VALUES
  ('ibn sina pharmaceuticals ltd.', 'the-ibn-sina-pharmaceutical-plc'),
  ('acme laboratories ltd.', 'acme-laboratories-ltd'),
  ('biopharma limited.', 'biopharma-limited'),
  ('popular pharmaceuticals ltd.', 'popular-pharmaceuticals-plc'),
  ('beximco pharmaceuticals ltd', 'beximco-pharmaceuticals-plc'),
  ('delta pharma ltd.', 'delta-pharma-plc'),
  ('aci limited', 'advanced-chemical-industries-plc'),
  ('eskayef pharmaceuticals ltd.', 'eskayef-pharmaceuticals-ltd'),
  ('radiant pharmacuticals ltd.', 'radiant-pharmaceuticals-ltd'),
  ('drug international ltd.', 'drug-international-ltd'),
  ('renata limited', 'renata-plc'),
  ('ziska pharmaceuticals ltd.', 'ziska-pharmaceuticals-ltd'),
  ('navana pharmaceuticals ltd.', 'navana-pharmaceuticals-ltd'),
  ('everest pharmaceuticals ltd.', 'everest-pharmaceuticals-ltd'),
  ('globe pharmacuticals ltd.', 'globe-pharmaceuticals-ltd'),
  ('orion pharma ltd.', 'orion-pharma-ltd'),
  ('general pharmaceuticals ltd.', 'general-pharmaceuticals-ltd'),
  ('nipro jmi pharma ltd.', 'nipro-jmi-pharma-ltd'),
  ('square pharmaceuticals ltd.', 'square-pharmaceuticals-plc'),
  ('incepta pharmaceuticals ltd.', 'incepta-pharmaceuticals-ltd'),
  ('sun pharmacuticals ltd.', 'sun-pharmaceutical-bangladesh-ltd'),
  ('unimed unihealth ltd.', 'unimed-unihealth-pharmaceuticals-ltd'),
  ('labaid pharmacuticals ltd.', 'labaid-pharma-ltd'),
  ('pharmasia limited', 'pharmasia-limited'),
  ('navana pharmacuticals ltd.', 'navana-pharmaceuticals-ltd')
) AS v(name, file) ON LOWER(TRIM(b."name")) = v.name
ON CONFLICT DO NOTHING;
