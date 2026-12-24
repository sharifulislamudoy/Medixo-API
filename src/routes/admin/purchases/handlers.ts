import { addToAverageCost } from "../../../lib/avg-cost";
import { getServerSession } from '../../../lib/context';
import { prisma } from "../../../lib/prisma";
import { protectPrice, updateReferenceCost } from "../../../lib/pricing";
import { moveStock } from "../../../lib/stock";

async function generatePurchaseNo() {
  const count = await prisma.purchase.count();
  return `PO-${(count + 1).toString().padStart(6, "0")}`;
}

export async function GET() {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const purchases = await prisma.purchase.findMany({
      include: {
        supplier: { select: { id: true, name: true, shopName: true, phone: true } },
        items: {
          include: {
            product: {
              select: { id: true, name: true, sku: true, image: true }
            }
          }
        }
      },
      orderBy: [{ purchaseDate: "desc" }, { createdAt: "desc" }],
    });
    return Response.json(purchases);
  } catch (error) {
    return Response.json({ error: "Failed to fetch purchases" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();
  const { supplierId, purchaseDate, paymentStatus, paidAmount, notes, items, updateProductDefaults } = body;

  if (!supplierId || !items || items.length === 0) {
    return Response.json({ error: "Missing required fields" }, { status: 400 });
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const purchaseNo = await generatePurchaseNo();
      let totalAmount = 0;
      for (const item of items) {
        totalAmount += item.quantity * item.costPrice;
      }

      // Validate paidAmount based on status
      let finalPaid = 0;
      if (paymentStatus === "PAID") {
        finalPaid = totalAmount;
      } else if (paymentStatus === "PARTIAL_PAID") {
        const p = parseFloat(paidAmount);
        if (isNaN(p) || p <= 0 || p >= totalAmount) {
          throw new Error("Paid amount must be greater than 0 and less than total");
        }
        finalPaid = p;
      } // else DUE -> 0

      const purchase = await tx.purchase.create({
        data: {
          purchaseNo,
          supplierId,
          purchaseDate: purchaseDate ? new Date(purchaseDate) : new Date(),
          paymentStatus: paymentStatus || "DUE",
          totalAmount,
          paidAmount: finalPaid,
          notes: notes || null,
        },
      });

      const supplierName = (await tx.vendor.findUnique({ where: { id: supplierId }, select: { name: true } }))?.name ?? null;
      for (const item of items) {
        const { productId, quantity, costPrice, profitMargin, costMargin, mrp, nextPurchasePrice } = item;
        const sellPrice = costPrice * (1 + profitMargin / 100);
        const totalCost = quantity * costPrice;

        await tx.purchaseItem.create({
          data: {
            purchaseId: purchase.id,
            productId,
            quantity,
            costPrice,
            profitMargin,
            costMargin: costMargin ?? null,
            sellPrice,
            totalCost,
            mrp: mrp || null,
          },
        });

        const balance = await moveStock(tx, {
          productId,
          change: quantity,
          type: "PURCHASE",
          reference: purchase.purchaseNo,
          party: supplierName,
        });
        await addToAverageCost(tx, productId, quantity, costPrice, balance);

        if (updateProductDefaults === true) {
          await tx.product.update({
            where: { id: productId },
            // Purchase info (MRP and this purchase's cost)
            data: {
              costPrice,
              costMargin: mrp ? Math.round(((mrp - costPrice) / mrp) * 10000) / 100 : undefined,
              nextPurchasePrice: nextPurchasePrice ?? null,
              mrp: mrp ?? undefined,
            },
          });
          // the new cost may leave the price under the minimum profit: raise it automatically
          await protectPrice(tx, productId);
        } else {
          // A real buy: the reference cost moves towards this rate (the sell price does not change)
          await updateReferenceCost(tx, productId, costPrice);
        }
      }
      return purchase;
    });
    return Response.json(result, { status: 201 });
  } catch (error: any) {
    console.error(error);
    return Response.json({ error: error.message || "Failed to create purchase" }, { status: 500 });
  }
}
