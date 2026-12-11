// prisma/delete-products.ts
// Deletes ALL products (with their stock rows and home-section links). Brands, generics, media are kept.
//
//   npm run products:delete                          -> shows what would be deleted, deletes nothing
//   npm run products:delete -- --yes                 -> deletes products (stops if orders/purchases/procurements use them)
//   npm run products:delete -- --yes --include-history
//        -> ALSO deletes every order, purchase, procurement and supplier offer (all transaction history)
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const args = process.argv.slice(2);
  const yes = args.includes("--yes");
  const includeHistory = args.includes("--include-history");

  const [products, stock, orderItems, orders, purchaseItems, purchases, procurementItems, procurements, offers, offerEntries] =
    await Promise.all([
      prisma.product.count(),
      prisma.stock.count(),
      prisma.orderItem.count(),
      prisma.order.count(),
      prisma.purchaseItem.count(),
      prisma.purchase.count(),
      prisma.procurementItem.count(),
      prisma.procurement.count(),
      prisma.supplierOffer.count(),
      prisma.supplierEntry.count({ where: { offerId: { not: null } } }),
    ]);

  console.log(`Products: ${products} | Stock rows: ${stock}`);
  console.log(`Linked history -> orders: ${orders} (${orderItems} items), purchases: ${purchases} (${purchaseItems} items), procurements: ${procurements} (${procurementItems} items), supplier offers: ${offers}`);

  const hasHistory = orderItems + purchaseItems + procurementItems > 0;

  if (!yes) {
    console.log("\nNothing deleted. Run again with --yes to delete.");
    if (hasHistory) console.log("Products are used in history above; deleting them also needs --include-history.");
    return;
  }

  if (hasHistory && !includeHistory) {
    console.log("\n⛔ Stopped: some products are used in orders/purchases/procurements.");
    console.log("   To delete that history too, run: npm run products:delete -- --yes --include-history");
    return;
  }

  await prisma.$transaction(async (tx) => {
    if (includeHistory) {
      // Ledger entries created from supplier offers, then offers (both restrict deletes)
      await tx.supplierEntry.deleteMany({ where: { offerId: { not: null } } });
      await tx.supplierOffer.deleteMany({});
      await tx.procurement.deleteMany({}); // items + assignments cascade
      await tx.purchase.deleteMany({});    // purchase items cascade
      await tx.order.deleteMany({});       // order items cascade
    }
    await tx.product.deleteMany({});       // stock + home-section links cascade
  }, { timeout: 120_000 });

  console.log(`\n✅ Deleted ${products} products${includeHistory ? ", plus all orders, purchases, procurements and supplier offers" : ""}.`);
  console.log("Now run: npm run seed:products");
}

main()
  .catch((e) => {
    console.error("❌", e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
