-- Every saved phone number becomes +880 and 10 digits: 01712345678 → +8801712345678.
-- The API that is already live must read both forms (src/lib/phone.ts), so deploy that first.
-- Left exactly as they are: numbers that do not fit (too short, too long, with words), and two accounts
-- that would become the same number. After this, any number without +880 in front is one of those.
CREATE FUNCTION pg_temp.bd_phone(v text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN v !~ '^[0-9০-৯+() .-]+$' THEN NULL
    WHEN n ~ '^(00880|880)0?[1-9][0-9]{9}$' THEN '+880' || right(n, 10)
    WHEN n ~ '^0[1-9][0-9]{9}$' THEN '+880' || right(n, 10)
    WHEN n ~ '^1[3-9][0-9]{8}$' THEN '+880' || n
  END
  FROM (SELECT regexp_replace(translate(v, '০১২৩৪৫৬৭৮৯', '0123456789'), '[^0-9]', '', 'g') AS n) d
$$;

WITH f AS (
  SELECT id, phone AS old, pg_temp.bd_phone(phone) AS phone FROM "User"
), ok AS (
  SELECT id, phone FROM f WHERE phone <> old AND (SELECT count(*) FROM f f2 WHERE f2.phone = f.phone) = 1
)
UPDATE "User" u SET phone = ok.phone FROM ok WHERE u.id = ok.id;

WITH f AS (
  SELECT id, phone AS old, pg_temp.bd_phone(phone) AS phone FROM "Marketer"
), ok AS (
  SELECT id, phone FROM f WHERE phone <> old AND (SELECT count(*) FROM f f2 WHERE f2.phone = f.phone) = 1
)
UPDATE "Marketer" m SET phone = ok.phone FROM ok WHERE m.id = ok.id;

-- the copy on every order (orders of one shop are found and merged by it)
UPDATE "Order" SET "customerPhone" = pg_temp.bd_phone("customerPhone")
WHERE pg_temp.bd_phone("customerPhone") <> "customerPhone";

UPDATE "Vendor" SET phone = pg_temp.bd_phone(phone) WHERE pg_temp.bd_phone(phone) <> phone;
UPDATE "Vendor" SET "mobileBankingNumber" = pg_temp.bd_phone("mobileBankingNumber")
WHERE pg_temp.bd_phone("mobileBankingNumber") <> "mobileBankingNumber";

-- the first default had a digit too many; the owner gave the right number (01995322033)
ALTER TABLE "AppSettings" ALTER COLUMN "invoicePhone" SET DEFAULT '+8801995322033';
UPDATE "AppSettings" SET "invoicePhone" = '+8801995322033' WHERE "invoicePhone" = '019953222033';
UPDATE "AppSettings" SET "invoicePhone" = pg_temp.bd_phone("invoicePhone")
WHERE pg_temp.bd_phone("invoicePhone") <> "invoicePhone";

-- sign-ins that worked hold the account's number; failed tries stay as they were typed
UPDATE "LoginEvent" SET phone = pg_temp.bd_phone(phone) WHERE success AND pg_temp.bd_phone(phone) <> phone;

DROP FUNCTION pg_temp.bd_phone(text);
