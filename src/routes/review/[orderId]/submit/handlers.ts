import { getServerSession } from '../../../../lib/context';
import { reviewResponse, submitReview } from "../../../../lib/reviews";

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
    const { rating, comment } = await req.json();
    await submitReview(session.user.id, orderId, rating, comment);
    return Response.json({ success: true });
  } catch (e) {
    return reviewResponse(e);
  }
}
