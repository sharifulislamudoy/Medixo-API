import { loadDeliveryOrder, respond, saveDeliveryChange } from "../../../../../lib/delivery-order";
import { keptQty } from "../../../../../lib/invoice";

// The customer refused the whole order (customer's choice). Every box still with him comes back.
// body (optional): { reason: "CUSTOMER" | "OUR_FAULT" }
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = await req.json().catch(() => ({}));
    const ourFault = body?.reason === "OUR_FAULT";
    const loaded = await loadDeliveryOrder(id);
    const after = loaded.order.items.map((l) =>
      ourFault
        ? { ...l, faultReturnQuantity: l.faultReturnQuantity + keptQty(l) }
        : { ...l, returnedQuantity: l.returnedQuantity + keptQty(l) },
    );
    const invoice = await saveDeliveryChange(loaded, after, { status: "RETURNED" }, "Full order returned");
    return Response.json({ message: "Order fully returned", invoice });
  } catch (error) {
    return respond(error, "Error in full return");
  }
}
