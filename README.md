# Medixo API

NestJS HTTP controllers, Prisma 6 and PostgreSQL. The three frontend projects require only this service URL. Set the timezone to Asia/Dhaka for order cutoffs, cash and earnings.

## Fresh Neon database

Use a fresh Neon database and its connection URL with `sslmode=require`. A direct connection can serve both local development and migration commands. For a pooled runtime deployment, use the direct connection string when executing database migrations.

```powershell
npm ci
Copy-Item .env.example .env
notepad .env
npm run db:deploy
npm run seed
npm run start:dev
```

Before running migrations or seed, fill in `DATABASE_URL`, `ADMIN_EMAIL`, `ADMIN_PHONE` and a unique `ADMIN_PASSWORD` of at least 12 characters. The seed is idempotent for the same admin identity. Login uses the phone number. The seed does not reset an existing password.

Check http://127.0.0.1:4000/api/health. To build for deployment run `npm run build` and `npm start`. Use `PORT` to override 4000.

## Existing Medixo database

The baseline describes the original schema at commit `10cd281b0921b4d49f91da39c05cfb8ce3f6b7eb`. Test the upgrade against a Neon branch cloned from the existing database. Keep an independent backup. Stop writes from the old application before switching.

1. In PowerShell set the shell's `$env:DATABASE_URL` to the clone's actual connection string. Confirm the live schema matches the baseline SQL in `prisma/migrations/20261204000000_original_schema/migration.sql`. An earlier or locally modified schema needs reconciliation before baselining.
2. On an existing matching schema, mark the baseline as already applied, then deploy the conversion.

```powershell
npx prisma migrate resolve --applied 20261204000000_original_schema
npm run db:deploy
```

3. Check account counts, sample invoice histories, purchases, procurement assignments and vendor contact details before switching the connection string. A fresh empty database uses the **Fresh Neon database** commands instead.

The conversion moves supplier contacts into Vendor, preserving the IDs used in purchases and assignments. The vendor record retains the former account profile excluding the password. Supplier user rows and their sessions/activity are removed. All users sign in again after migration. If a supplier also owns customer orders, the order foreign key stops the transaction. Resolve that identity on the clone before retrying. Historical migrations already recorded by the previous checkout should be retained in its repository.

## API organization

- `src/main.ts` boots NestJS. `auth.controller.ts` handles sign-in, session lookup and sign-out.
- `src/routes.ts` registers resource endpoints and their allowed roles. `src/transport.ts` validates sessions against the database and checks roles before handlers run. Only session digests are stored.
- `src/routes/` contains catalogue, order, procurement, stock, shipment, review and content operations.
- `src/management.ts` handles account approval, delivery code changes and vendor creation. `queries.ts` and `views.ts` serve fixed projections to server-rendered pages.
- Customer and delivery registrations start pending. Admin accounts are provisioned through the seed. Signing in again replaces older sessions for a customer or courier. Sessions last seven days.
- `GROQ_API_KEY` enables the external AI features. Without it, the product search and activity assessment use local fallbacks.
- `src/media.controller.ts` serves the admin Media Library (`/api/admin/media`). Uploads use Cloudinary's signed API with `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` (optional `CLOUDINARY_FOLDER`, default `medixo`). No upload preset is used.

## Product import and media

```powershell
npm run seed:products                          # reads prisma/data/products-large-pharma.xlsx
npm run seed:products -- "D:\path\file.xlsx"   # another Excel file
npm run seed:products -- --dry-run             # calculate prices only
npm run media:sync                             # add images already used on the site to the Media Library
```

Pricing: Square, Beximco, Renata, Opsonin, ACME and Drug International sell at MRP minus 14–15%. Other MEDICINE products sell at cost + 20–30 Tk, all other categories at cost + 30–40 Tk. The sell price never exceeds MRP or drops below cost. New products start with stock 0 and the `/Logo.png` placeholder image. Re-running updates prices but never touches images or stock. Flagged rows are written to `seed-products-report.csv`.
