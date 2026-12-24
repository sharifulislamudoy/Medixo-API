-- Phone numbers saved as "+880 1711-234567", "8801711234567", "01711 234567" … become 01711234567,
-- the one form login, registration and search now use. A number already taken in that form is left alone.
WITH d AS (
  SELECT id, regexp_replace(phone, '[^0-9]', '', 'g') AS digits FROM "User"
), s AS (
  SELECT id,
    CASE
      WHEN digits LIKE '00880%' THEN substr(digits, 6)
      WHEN digits LIKE '880%' THEN substr(digits, 4)
      ELSE digits
    END AS n
  FROM d
), f AS (
  SELECT id, CASE WHEN length(n) = 10 AND n LIKE '1%' THEN '0' || n ELSE n END AS phone FROM s
), ok AS (
  SELECT f.id, f.phone FROM f
  WHERE f.phone ~ '^01[3-9][0-9]{8}$'
    AND f.phone <> (SELECT phone FROM "User" u WHERE u.id = f.id)
    AND NOT EXISTS (SELECT 1 FROM "User" u2 WHERE u2.phone = f.phone)
    -- two old accounts that become the same number: leave both as they are
    AND (SELECT count(*) FROM f f2 WHERE f2.phone = f.phone) = 1
)
UPDATE "User" u SET phone = ok.phone FROM ok WHERE u.id = ok.id;
