// Runs after `npm install`. On a Vercel PRODUCTION build it applies the pending database migrations
// (prisma migrate deploy) before the new code goes live. If that fails the build fails, and Vercel keeps
// serving the previous version. Preview builds and other machines do nothing here.
//
// Address: MIGRATE_DATABASE_URL if set, else DATABASE_URL. Migrations need a direct connection, so Neon's
// "-pooler" is taken out of the host name.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export function directUrl(value) {
  const url = new URL(value);
  url.hostname = url.hostname.replace(/^([^.]+)-pooler\./, "$1.");
  url.searchParams.delete("pgbouncer");
  url.searchParams.delete("connection_limit");
  // Neon may need a few seconds to wake up
  if (!url.searchParams.has("connect_timeout")) url.searchParams.set("connect_timeout", "30");
  return url.toString();
}

function main() {
  if (process.env.VERCEL_ENV !== "production") return;
  const value = process.env.MIGRATE_DATABASE_URL || process.env.DATABASE_URL;
  if (!value) {
    console.error("Migrations: set DATABASE_URL in Vercel (Production).");
    process.exit(1);
  }
  let url;
  try {
    url = directUrl(value);
  } catch {
    // never print the value: it holds the password
    console.error("Migrations: the database address in Vercel is not a valid URL.");
    process.exit(1);
  }
  console.log("Applying database migrations…");
  const r = spawnSync("npx", ["prisma", "migrate", "deploy"], { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } });
  if (r.status !== 0) {
    console.error("Migrations failed: this version is not deployed, the previous one stays live.");
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main();
