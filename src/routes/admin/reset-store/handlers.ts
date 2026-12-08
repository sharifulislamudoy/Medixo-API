import { getServerSession } from '../../../lib/context';
import { prisma } from "../../../lib/prisma";

export async function POST(req: Request) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { confirmText } = await req.json();
  if (confirmText !== "Reset My Store") {
    return Response.json({ error: "Invalid confirmation text" }, { status: 400 });
  }

  try {
    // Delete all stock records
    await prisma.stock.deleteMany({});
    return Response.json({ message: "Store reset successfully" });
  } catch (error) {
    console.error("Reset store error:", error);
    return Response.json({ error: "Failed to reset store" }, { status: 500 });
  }
}
