import { applyChanges, loadDeliveryOrder, preview, respond, returnChanges, saveDeliveryChange } from "../../../../../lib/delivery-order";
import { keptQty } from "../../../../../lib/invoice";

// Record returns without delivering yet. If nothing is left to deliver, the order becomes RETURNED.
// body: { items: { productId, returnedQuantity, reason: "CUSTOMER" | "OUR_FAULT" }[], preview?: boolean }
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const { items, preview: onlyPreview } = await req.json();
    const loaded = await loadDeliveryOrder(id);
    const after = applyChanges(loaded.order, returnChanges(items));
    if (onlyPreview) return preview(loaded.order, after);
    const nothingLeft = after.every((l) => keptQty(l) === 0);
    const invoice = await saveDeliveryChange(
      loaded,
      after,
      nothingLeft ? { status: "RETURNED" } : {},
      "Returned at delivery",
    );
    return Response.json({ message: "Return processed successfully", invoice });
  } catch (error) {
    return respond(error, "Error processing return");
  }
}
