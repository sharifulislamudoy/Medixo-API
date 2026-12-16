import { collectFromStatus, HttpError, loadDeliveryOrder, respond, saveDeliveryChange } from "../../../../lib/delivery-order";

// Mark delivered with no changes (older app versions). body: { paymentStatus: "DUE" | "PAID" }
// PAID = this order's amount was collected in cash; DUE = nothing collected.
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { paymentStatus } = await req.json();
    if (!["DUE", "PAID"].includes(paymentStatus)) throw new HttpError(400, "Invalid payment status");
    const loaded = await loadDeliveryOrder(id);
    await saveDeliveryChange(loaded, loaded.order.items, { status: "DELIVERED", collect: collectFromStatus(paymentStatus) }, "Delivered");
    return Response.json({ message: "Order marked as delivered" });
  } catch (error) {
    return respond(error, "Error marking order delivered");
  }
}
