/**
 * Fills Product.genericId from prisma/data/product-generics.json.
 *
 *   npm run seed:generics -- --dry-run         -> only shows what would change, writes nothing
 *   npm run seed:generics                      -> fills products that have no generic yet (high-confidence matches only)
 *   npm run seed:generics -- --include-review  -> also fills the "review" matches (same brand name from another company, or a near-identical spelling)
 *   npm run seed:generics -- --overwrite       -> also replaces generics that are already set
 *
 * The mapping was built from public MedEx Bangladesh brand lists (2021-2022). Surgical items, condoms and soap/shampoo
 * were skipped on purpose. Products that could not be matched are left empty and listed in
 * prisma/data/generic-seed-report.csv so they can be filled by hand from the admin panel.
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry-run");
const OVERWRITE = args.has("--overwrite");
const INCLUDE_REVIEW = args.has("--include-review");

const DATA_FILE = path.join(__dirname, "data", "product-generics.json");
const REPORT_FILE = path.join(__dirname, "data", "generic-seed-report.csv");

type Item = { name: string; brand: string | null; generic: string; confidence: "high" | "review"; note?: string };

const norm = (s: string | null | undefined) =>
  (s || "").replace(/\binactive\s*$/i, "").replace(/\s+/g, " ").trim().toLowerCase();
const csv = (v: unknown) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function main() {
  const { items } = JSON.parse(readFileSync(DATA_FILE, "utf8")) as { items: Item[] };
  const usable = items.filter((i) => i.confidence === "high" || INCLUDE_REVIEW);

  // name + brand first; name alone only when that name maps to a single generic
  const byNameBrand = new Map<string, Item>();
  const byName = new Map<string, Item | null>();
  for (const it of usable) {
    byNameBrand.set(`${norm(it.name)}|${norm(it.brand)}`, it);
    const k = norm(it.name);
    const prev = byName.get(k);
    byName.set(k, prev === undefined ? it : prev && prev.generic.toLowerCase() === it.generic.toLowerCase() ? prev : null);
  }

  const products = await prisma.product.findMany({
    select: { id: true, name: true, genericId: true, brand: { select: { name: true } }, generic: { select: { name: true } } },
  });

  const plan = new Map<string, string[]>(); // generic name -> product ids
  const report: string[] = ["product,brand,current_generic,status,generic,note"];
  let alreadySet = 0, unmatched = 0, reviewOnly = 0;
  const reviewKeys = new Set(items.filter((i) => i.confidence === "review").map((i) => `${norm(i.name)}|${norm(i.brand)}`));

  for (const p of products) {
    const it = byNameBrand.get(`${norm(p.name)}|${norm(p.brand?.name)}`) ?? byName.get(norm(p.name)) ?? undefined;
    if (!it) {
      const isReview = reviewKeys.has(`${norm(p.name)}|${norm(p.brand?.name)}`);
      if (isReview) reviewOnly++; else unmatched++;
      if (!p.genericId) report.push([p.name, p.brand?.name, "", isReview ? "REVIEW (run with --include-review)" : "NOT FOUND", "", ""].map(csv).join(","));
      continue;
    }
    if (p.genericId && !OVERWRITE) { alreadySet++; continue; }
    if (p.generic?.name.toLowerCase() === it.generic.toLowerCase()) { alreadySet++; continue; }
    const list = plan.get(it.generic) ?? [];
    list.push(p.id);
    plan.set(it.generic, list);
    if (it.confidence === "review") report.push([p.name, p.brand?.name, p.generic?.name, "FILLED FROM REVIEW", it.generic, it.note].map(csv).join(","));
  }

  const toUpdate = [...plan.values()].reduce((n, ids) => n + ids.length, 0);
  console.log(`📦 Products in database: ${products.length}`);
  console.log(`✅ Will set generic on: ${toUpdate} products (${plan.size} different generics)`);
  console.log(`⏭️  Already had a generic (kept): ${alreadySet}${OVERWRITE ? "" : "  — use --overwrite to replace"}`);
  if (!INCLUDE_REVIEW) console.log(`🔎 Review-only matches skipped: ${reviewOnly}  — use --include-review to fill them too`);
  console.log(`❔ Not found (surgical/devices/new brands etc.): ${unmatched}`);

  writeFileSync(REPORT_FILE, report.join("\n"), "utf8");
  console.log(`📝 Products still without a generic are listed in ${path.relative(process.cwd(), REPORT_FILE)}`);

  if (DRY_RUN) {
    const sample = [...plan.entries()].slice(0, 10).map(([g, ids]) => `   ${g}  ← ${ids.length} product(s)`);
    console.log("\nDry run — nothing was written. Sample:\n" + sample.join("\n"));
    return;
  }

  // reuse existing Generic rows case-insensitively (the name column is unique and case-sensitive)
  const existing = await prisma.generic.findMany({ select: { id: true, name: true } });
  const genericId = new Map(existing.map((g) => [g.name.toLowerCase(), g.id]));
  const missing = [...new Set([...plan.keys()].filter((g) => !genericId.has(g.toLowerCase())))];
  if (missing.length) {
    await prisma.generic.createMany({ data: missing.map((name) => ({ name })), skipDuplicates: true });
    (await prisma.generic.findMany({ select: { id: true, name: true } })).forEach((g) => {
      if (!genericId.has(g.name.toLowerCase())) genericId.set(g.name.toLowerCase(), g.id);
    });
  }
  console.log(`🧪 New generics created: ${missing.length}`);

  let done = 0;
  const entries = [...plan.entries()];
  for (let i = 0; i < entries.length; i += 25) {
    const chunk = entries.slice(i, i + 25);
    await prisma.$transaction(
      chunk.map(([g, ids]) => prisma.product.updateMany({ where: { id: { in: ids } }, data: { genericId: genericId.get(g.toLowerCase())! } })),
    );
    done += chunk.reduce((n, [, ids]) => n + ids.length, 0);
    process.stdout.write(`\r   updated ${done}/${toUpdate}`);
  }
  console.log(`\n🎉 Done. Generic set on ${done} products.`);
}

main()
  .catch((e) => { console.error("❌", e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
