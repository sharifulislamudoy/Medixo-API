import { addToAverageCost } from "../../../../lib/avg-cost";
import { lastCosts } from "../../../../lib/last-costs";
import { protectPrice } from "../../../../lib/pricing";
import { getServerSession } from '../../../../lib/context';
import { prisma } from "../../../../lib/prisma";
import { moveStock } from "../../../../lib/stock";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  try {
    const purchase = await prisma.purchase.findUnique({
      where: { id },
      include: {
        supplier: true,
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                sku: true,
                image: true,
                nextPurchasePrice: true,
                mrp: true,
              },
            },
          },
        },
      },
    });
    if (!purchase) return Response.json({ error: "Not found" }, { status: 404 });
    const costs = await lastCosts(purchase.items.map((i) => i.productId), id);
    return Response.json({
      ...purchase,
      items: purchase.items.map((i) => ({ ...i, lastCosts: costs[i.productId] ?? [] })),
    });
  } catch (error) {
    return Response.json({ error: "Failed to fetch" }, { status: 500 });
  }
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const body = await req.json();
  const { supplierId, purchaseDate, paymentStatus, paidAmount, notes, items, updateProductDefaults } = body;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const existing = await tx.purchase.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!existing) throw new Error("Purchase not found");

      // Net change per product (new quantity - old quantity) is booked once in stock history
      const netChange = new Map<string, number>();
      const priceOf = new Map<string, number>();
      for (const oldItem of existing.items) {
        netChange.set(oldItem.productId, (netChange.get(oldItem.productId) || 0) - oldItem.quantity);
      }

      await tx.purchaseItem.deleteMany({ where: { purchaseId: id } });

      let totalAmount = 0;
      for (const item of items) {
        totalAmount += item.quantity * item.costPrice;
      }

      // Validate paid amount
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

      const updatedPurchase = await tx.purchase.update({
        where: { id },
        data: {
          supplierId,
          purchaseDate: new Date(purchaseDate),
          paymentStatus,
          totalAmount,
          paidAmount: finalPaid,
          notes: notes || null,
        },
      });

      for (const item of items) {
        const { productId, quantity, costPrice, profitMargin, costMargin, mrp, nextPurchasePrice } = item;
        const sellPrice = costPrice * (1 + profitMargin / 100);
        const totalCost = quantity * costPrice;

        await tx.purchaseItem.create({
          data: {
            purchaseId: id,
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

        netChange.set(productId, (netChange.get(productId) || 0) + quantity);
        priceOf.set(productId, costPrice);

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
        }
      }
      const supplierName = (await tx.vendor.findUnique({ where: { id: updatedPurchase.supplierId }, select: { name: true } }))?.name ?? null;
      for (const [productId, change] of netChange) {
        const balance = await moveStock(tx, {
          productId,
          change,
          type: "PURCHASE_EDIT",
          reference: updatedPurchase.purchaseNo,
          party: supplierName,
          note: "Purchase edited",
        });
        // more boxes than before: they join the moving average at this purchase's price
        // (fewer boxes or a deleted purchase: boxes go out, the average stays)
        if (change > 0) await addToAverageCost(tx, productId, change, priceOf.get(productId) ?? 0, balance);
      }
      return updatedPurchase;
    });
    return Response.json(result);
  } catch (error: any) {
    console.error(error);
    return Response.json({ error: error.message || "Failed to update purchase" }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  try {
    await prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findUnique({
        where: { id },
        include: { items: true, supplier: { select: { name: true } } },
      });
      if (!purchase) throw new Error("Purchase not found");
      for (const item of purchase.items) {
        await moveStock(tx, {
          productId: item.productId,
          change: -item.quantity,
          type: "PURCHASE_DELETE",
          reference: purchase.purchaseNo,
          party: purchase.supplier?.name ?? null,
          note: "Purchase deleted",
        });
      }
      await tx.purchase.delete({ where: { id } });
    });
    return Response.json({ message: "Deleted successfully" });
  } catch (error) {
    return Response.json({ error: "Failed to delete" }, { status: 500 });
  }
}
