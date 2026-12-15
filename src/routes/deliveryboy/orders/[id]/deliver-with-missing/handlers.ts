import { applyChanges, loadDeliveryOrder, preview, respond, saveDeliveryChange } from "../../../../../lib/delivery-order";

// Missing = we bought it but it was left out while packing (our mistake).
// The customer does not pay for it and still gets the offer. The boxes are back in our stock.
// body: { items: { productId, missingQuantity }[], preview?: boolean }
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { items, preview: onlyPreview } = await req.json();
    const loaded = await loadDeliveryOrder(id);
    const after = applyChanges(
      loaded.order,
      (Array.isArray(items) ? items : []).map((i: any) => ({ productId: i?.productId, missingQuantity: i?.missingQuantity })),
    );
    if (onlyPreview) return preview(loaded.order, after);
    // Order stays SHIPPED: the delivery man delivers the rest afterwards
    const invoice = await saveDeliveryChange(loaded, after, {}, "Missing at delivery");
    return Response.json({ message: "Missing items recorded", invoice });
  } catch (error) {
    return respond(error, "Error recording missing items");
  }
}
