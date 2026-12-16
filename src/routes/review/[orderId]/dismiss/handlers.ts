import { getServerSession } from '../../../../lib/context';
import { dismissReview, reviewResponse } from "../../../../lib/reviews";

// "Skip": the popup does not come back for this order (the customer can still rate it from the bell)
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ orderId: string }> }
) {
  const session = await getServerSession();
  if (!session?.user?.id) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { orderId } = await params;
  try {
    await dismissReview(session.user.id, orderId);
    return Response.json({ success: true });
  } catch (e) {
    return reviewResponse(e);
  }
}
