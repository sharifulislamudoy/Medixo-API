// prisma/refresh-open-offers.ts
// One-time fix for orders placed before offers were decided at order time: every PENDING and
// PROCESSING order gets its offers decided again (order offer → personal offer on what is left →
// monthly → product offers → rounding) and its total saved, so the customer, the admin, the invoice
// and the reports all show the same amount. SHIPPED / DELIVERED orders are not touched.
//
//   npm run offers:refresh            (shows what would change, changes nothing)
//   npm run offers:refresh -- --apply (saves the changes)
import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { getAppSettings, refreshOffers } from "../src/lib/offers";

const apply = process.argv.includes("--apply");

async function main() {
  const settings = await getAppSettings(prisma);
  const orders = await prisma.order.findMany({
    where: { status: { in: ["PENDING", "PROCESSING"] } },
    select: { id: true, invoiceNo: true, status: true, totalAmount: true, customerShopName: true, customerName: true },
    orderBy: { orderDate: "asc" },
  });
  let changed = 0;
  for (const o of orders) {
    let after = o.totalAmount;
    try {
      await prisma.$transaction(
        async (tx) => {
          after = (await refreshOffers(tx, o.id, settings)).total;
          // dry run: undo everything this order did
          if (!apply) throw new DryRun();
        },
        { timeout: 30000 },
      );
    } catch (e) {
      if (!(e instanceof DryRun)) throw e;
    }
    if (after !== o.totalAmount) {
      changed++;
      console.log(`#${o.invoiceNo} ${o.status} ${o.customerShopName || o.customerName}: ৳${o.totalAmount} → ৳${after}`);
    }
  }
  console.log(`\n${orders.length} open orders checked, ${changed} ${apply ? "updated" : "would change"}.`);
  if (!apply && changed) console.log("Run again with  npm run offers:refresh -- --apply  to save.");
}
class DryRun extends Error {}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
