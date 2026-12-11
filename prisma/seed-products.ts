// prisma/seed-products.ts
// Imports the LargePharma product Excel (Product, Cost, Price(MRP), Category, Brand) into Product + Stock.
//
//   npm run seed:products                          -> prisma/data/products-large-pharma.xlsx
//   npm run seed:products -- "D:\path\file.xlsx"   -> another file
//   npm run seed:products -- --dry-run             -> calculate only, write nothing
//
// Re-running is safe: products are matched by slug. Existing products get updated prices/category/brand,
// but their image and stock are never touched. New products start with stock 0.
import "dotenv/config";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { PrismaClient, ProductCategory } from "@prisma/client";
import { slugify } from "../src/lib/slugify";

const prisma = new PrismaClient();

const DEFAULT_FILE = path.join(__dirname, "data", "products-large-pharma.xlsx");
const PLACEHOLDER_IMAGE = "/Logo.png";

// ---------- Pricing rules ----------
// 1) Brand is one of these companies          -> Sell = MRP - 14% to 15%
// 2) Category MEDICINE (any other brand)      -> Sell = Cost + 20 to 30 Tk
// 3) Every other category (any other brand)   -> Sell = Cost + 30 to 40 Tk
// Safety: Sell never goes above MRP and never below Cost. Every adjusted row is listed in the report CSV.
const DISCOUNT_BRANDS = ["square", "beximco", "renata", "opsonin", "acme", "drug international"];

const CATEGORY_MAP: Record<string, ProductCategory> = {
  MEDICINE: "MEDICINE",
  OTC: "OTC",
  SURGICAL: "SURGICAL",
  SURGICALS: "SURGICAL",
  EYEDROPS: "EYE_DROPS",
  EYEDROP: "EYE_DROPS",
  HARBALUNANI: "HERBAL",
  HERBALUNANI: "HERBAL",
  HERBAL: "HERBAL",
  CONDOMS: "CONDOMS",
  CONDOM: "CONDOMS",
  INJECTABLES: "INJECTABLE",
  INJECTABLE: "INJECTABLE",
  DIABETESCARE: "DIABETES_CARE",
  SOAPSHAMPOO: "SOAP_SHAMPOO",
  CARDIAC: "CARDIAC",
  MEDIDEVICE: "MEDI_DEVICE",
};

type Row = { line: number; name: string; brand: string | null; category: ProductCategory; rawCategory: string; cost: number; mrp: number; active: boolean };
type Priced = Row & { slug: string; sellPrice: number; profitMargin: number; costMargin: number | null; rule: string; flags: string[] };

// SKU = plain zero-padded number ("0001"). Old "SKU-0001" values are still read for numbering.
const skuNumber = (sku: string) => Number(sku.match(/^(?:SKU-)?(\d+)$/)?.[1] || 0);
const formatSku = (n: number) => String(n).padStart(4, "0");

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

// Deterministic 0..1 value per product, so re-running the seed gives the same prices.
function stableFraction(key: string) {
  return parseInt(createHash("sha1").update(key).digest("hex").slice(0, 8), 16) / 0xffffffff;
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if ("result" in value) return String(value.result ?? "");
    if ("richText" in value) return value.richText.map((t) => t.text).join("");
    if ("text" in value) return String(value.text);
  }
  return String(value);
}

function money(value: ExcelJS.CellValue) {
  if (typeof value === "number") return value;
  const n = parseFloat(cellText(value).replace(/[^\d.\-]/g, ""));
  return Number.isFinite(n) ? n : NaN;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

async function readRows(file: string) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw new Error("The workbook has no sheet");

  // Find the header row (the one containing "Product" and "Cost").
  let headerRow = 0;
  const col: Record<string, number> = {};
  for (let r = 1; r <= Math.min(sheet.rowCount, 20) && !headerRow; r++) {
    sheet.getRow(r).eachCell((cell, c) => {
      const h = cellText(cell.value).trim().toLowerCase();
      if (["product", "cost", "price", "mrp", "category", "brand", "company"].includes(h)) col[h] = c;
    });
    if (col.product && col.cost) headerRow = r;
    else Object.keys(col).forEach((k) => delete col[k]);
  }
  const mrpCol = col.mrp || col.price;
  const brandCol = col.brand || col.company;
  if (!headerRow || !mrpCol || !col.category) throw new Error("Header row with Product, Cost, Price/MRP, Category not found");

  const rows: Row[] = [];
  const skipped: { line: number; name: string; reason: string }[] = [];
  for (let r = headerRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    let name = clean(cellText(row.getCell(col.product).value));
    if (!name) continue;
    const rawCategory = clean(cellText(row.getCell(col.category).value));
    const category = CATEGORY_MAP[rawCategory.toUpperCase().replace(/[^A-Z]/g, "")];
    const cost = money(row.getCell(col.cost).value);
    const mrp = money(row.getCell(mrpCol).value);
    const brand = brandCol ? clean(cellText(row.getCell(brandCol).value)) || null : null;

    if (!category) { skipped.push({ line: r, name, reason: `Unknown category "${rawCategory}"` }); continue; }
    if (!Number.isFinite(mrp) || mrp <= 0) { skipped.push({ line: r, name, reason: "MRP missing or 0" }); continue; }

    const active = !/\binactive\s*$/i.test(name);
    name = clean(name.replace(/\binactive\s*$/i, ""));
    rows.push({ line: r, name, brand, category, rawCategory, cost: Number.isFinite(cost) ? Math.max(0, cost) : 0, mrp, active });
  }
  return { rows, skipped };
}

// Same name + same brand appears more than once -> keep the row that has a real cost (first one otherwise).
function dedupe(rows: Row[]) {
  const map = new Map<string, Row>();
  const duplicates: Row[] = [];
  for (const row of rows) {
    const key = `${row.name.toLowerCase()}|${(row.brand || "").toLowerCase()}`;
    const kept = map.get(key);
    if (!kept) { map.set(key, row); continue; }
    if (kept.cost <= 0 && row.cost > 0) { map.set(key, row); duplicates.push(kept); }
    else duplicates.push(row);
  }
  return { unique: [...map.values()], duplicates };
}

function price(row: Row): Omit<Priced, "slug"> {
  const brand = (row.brand || "").toLowerCase();
  const fraction = stableFraction(`${row.name}|${row.brand}`);
  const flags: string[] = [];
  let sell: number;
  let rule: string;

  if (DISCOUNT_BRANDS.some((b) => brand.includes(b))) {
    const discount = Math.round((14 + fraction) * 10) / 10; // 14.0% .. 15.0%
    sell = Math.round(row.mrp * (1 - discount / 100));
    rule = `MRP - ${discount}%`;
  } else if (row.cost <= 0) {
    sell = row.mrp;
    rule = "Cost missing -> MRP";
    flags.push("COST_MISSING");
  } else if (row.category === "MEDICINE") {
    const add = 20 + Math.floor(fraction * 11); // 20..30 Tk
    sell = row.cost + add;
    rule = `Cost + ${add} Tk`;
  } else {
    const add = 30 + Math.floor(fraction * 11); // 30..40 Tk
    sell = row.cost + add;
    rule = `Cost + ${add} Tk`;
  }

  if (sell > row.mrp) { sell = row.mrp; flags.push("CAPPED_AT_MRP"); }
  if (row.cost > 0 && sell < row.cost) { sell = Math.min(row.cost, row.mrp); flags.push("RAISED_TO_COST"); }
  if (row.cost > 0 && row.cost >= row.mrp) flags.push("COST_NOT_BELOW_MRP");
  if (row.cost <= 0 && !flags.includes("COST_MISSING")) flags.push("COST_MISSING");

  sell = round2(sell);
  return {
    ...row,
    sellPrice: sell,
    profitMargin: row.cost > 0 ? round4(((sell - row.cost) / row.cost) * 100) : 0,
    costMargin: row.cost > 0 ? round2(((row.mrp - row.cost) / row.mrp) * 100) : null, // Purchase Discount (%)
    rule,
    flags,
  };
}

// slug = product name; if two different brands share a name, the brand is added to the slug.
function assignSlugs(rows: Omit<Priced, "slug">[]): Priced[] {
  const byBase = new Map<string, number>();
  rows.forEach((r) => { const b = slugify(r.name); byBase.set(b, (byBase.get(b) || 0) + 1); });
  const used = new Set<string>();
  return rows.map((r) => {
    const base = slugify(r.name) || "product";
    let slug = byBase.get(base)! > 1 && r.brand ? `${base}-${slugify(r.brand.split(" ")[0])}` : base;
    let n = 1;
    const start = slug;
    while (used.has(slug)) slug = `${start}-${n++}`;
    used.add(slug);
    return { ...r, slug };
  });
}

function csv(value: unknown) {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const file = path.resolve(args.find((a) => !a.startsWith("--")) || DEFAULT_FILE);
  if (!existsSync(file)) throw new Error(`Excel file not found: ${file}`);

  const { rows, skipped } = await readRows(file);
  const { unique, duplicates } = dedupe(rows);
  const priced = assignSlugs(unique.map(price));

  const flagged = priced.filter((p) => p.flags.length);
  const count = (flag: string) => priced.filter((p) => p.flags.includes(flag)).length;
  console.log(`📄 ${path.basename(file)}: ${rows.length} rows read, ${skipped.length} skipped, ${duplicates.length} duplicates merged`);
  console.log(`🧮 ${priced.length} products priced | inactive: ${priced.filter((p) => !p.active).length}`);
  console.log(`⚠️  cost missing: ${count("COST_MISSING")} | capped at MRP: ${count("CAPPED_AT_MRP")} | raised to cost: ${count("RAISED_TO_COST")}`);

  const reportPath = path.resolve("seed-products-report.csv");
  const header = "excel_row,name,brand,category,cost,mrp,sell_price,profit_margin_pct,purchase_discount_pct,rule,flags,active";
  const lines = flagged.map((p) => [p.line, p.name, p.brand, p.category, p.cost, p.mrp, p.sellPrice, p.profitMargin, p.costMargin, p.rule, p.flags.join(" "), p.active].map(csv).join(","));
  skipped.forEach((s) => lines.push([s.line, s.name, "", "", "", "", "", "", "", "SKIPPED", s.reason, ""].map(csv).join(",")));
  writeFileSync(reportPath, [header, ...lines].join("\n"));
  console.log(`📝 Review list (flagged + skipped rows): ${reportPath}`);

  if (dryRun) { console.log("Dry run: nothing written to the database."); return; }

  // Brands
  const brandNames = [...new Set(priced.map((p) => p.brand).filter((b): b is string => !!b))];
  const existingBrands = await prisma.brand.findMany({ select: { id: true, name: true } });
  const brandId = new Map(existingBrands.map((b) => [b.name.toLowerCase(), b.id]));
  const newBrands = brandNames.filter((b) => !brandId.has(b.toLowerCase()));
  if (newBrands.length) {
    await prisma.brand.createMany({ data: newBrands.map((name) => ({ name })), skipDuplicates: true });
    (await prisma.brand.findMany({ select: { id: true, name: true } })).forEach((b) => brandId.set(b.name.toLowerCase(), b.id));
  }

  // Existing products (matched by slug) and the next SKU number
  const existing = await prisma.product.findMany({ select: { id: true, slug: true, sku: true } });
  const existingBySlug = new Map(existing.map((p) => [p.slug, p.id]));
  const usedSkus = new Set(existing.map((p) => p.sku));
  let nextSku = existing.reduce((max, p) => Math.max(max, skuNumber(p.sku)), 0) + 1;
  const takeSku = () => {
    let sku = formatSku(nextSku++);
    while (usedSkus.has(sku)) sku = formatSku(nextSku++);
    usedSkus.add(sku);
    return sku;
  };

  const fields = (p: Priced) => ({
    name: p.name,
    category: p.category,
    mrp: p.mrp,
    costPrice: p.cost,
    sellPrice: p.sellPrice,
    profitMargin: p.profitMargin,
    costMargin: p.costMargin,
    status: p.active,
    brandId: p.brand ? brandId.get(p.brand.toLowerCase()) ?? null : null,
  });

  const toCreate = priced.filter((p) => !existingBySlug.has(p.slug));
  const toUpdate = priced.filter((p) => existingBySlug.has(p.slug));

  let created = 0;
  for (let i = 0; i < toCreate.length; i += 500) {
    const chunk = toCreate.slice(i, i + 500);
    const products = await prisma.product.createManyAndReturn({
      data: chunk.map((p) => ({ ...fields(p), slug: p.slug, sku: takeSku(), image: PLACEHOLDER_IMAGE })),
      select: { id: true },
    });
    await prisma.stock.createMany({ data: products.map((p) => ({ productId: p.id, quantity: 0 })), skipDuplicates: true });
    created += products.length;
    console.log(`   created ${created}/${toCreate.length}`);
  }

  let updated = 0;
  for (let i = 0; i < toUpdate.length; i += 100) {
    const chunk = toUpdate.slice(i, i + 100);
    await prisma.$transaction(chunk.map((p) => prisma.product.update({ where: { slug: p.slug }, data: fields(p) })));
    updated += chunk.length;
  }

  // Any product without a stock row gets one with quantity 0.
  const withoutStock = await prisma.product.findMany({ where: { stock: null }, select: { id: true } });
  if (withoutStock.length) {
    await prisma.stock.createMany({ data: withoutStock.map((p) => ({ productId: p.id, quantity: 0 })), skipDuplicates: true });
  }

  console.log(`✅ Products: ${created} created, ${updated} updated, ${newBrands.length} new brands, ${withoutStock.length} stock rows added`);
}

main()
  .catch((e) => {
    console.error("❌", e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
