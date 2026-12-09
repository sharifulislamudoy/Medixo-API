BEGIN;
UPDATE "User" u SET "deliveryCodeId"=a."deliveryCodeId"
FROM "Area" a WHERE u."areaId"=a.id AND u.role='SHOP_OWNER'
AND u."deliveryCodeId" IS NULL AND a."deliveryCodeId" IS NOT NULL;
UPDATE "Order" o SET "deliveryCodeId"=u."deliveryCodeId"
FROM "User" u WHERE o."userId"=u.id AND o."deliveryCodeId" IS NULL
AND u."deliveryCodeId" IS NOT NULL AND o.status IN ('PENDING','PROCESSING');
COMMIT;
