import { applyChanges, collectFromStatus, loadDeliveryOrder, preview, respond, returnChanges, saveDeliveryChange, HttpError } from "../../../../../lib/delivery-order";

// Deliver now, with some boxes returned at the door.
// body: { paymentStatus: "DUE" | "PAID", items: { productId, returnedQuantity, reason: "CUSTOMER" | "OUR_FAULT" }[], preview?: boolean }
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { paymentStatus, items, preview: onlyPreview } = await req.json();
    const loaded = await loadDeliveryOrder(id);
    const after = applyChanges(loaded.order, returnChanges(items));
    if (onlyPreview) return preview(loaded.order, after);
    if (!["DUE", "PAID"].includes(paymentStatus)) throw new HttpError(400, "Invalid payment status");
    const invoice = await saveDeliveryChange(loaded, after, { status: "DELIVERED", collect: collectFromStatus(paymentStatus) }, "Returned at delivery");
    return Response.json({ message: "Order delivered with returns", invoice });
  } catch (error) {
    return respond(error, "Error delivering with return");
  }
}
