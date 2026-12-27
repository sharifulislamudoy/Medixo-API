// Whose delivery is it? One rule for the delivery app, earnings, the live map and invoices:
//   pinned to a delivery man (OrderRider) → his, whatever the delivery code
//   not pinned                            → whoever has the order's delivery code
import type { Prisma } from "@prisma/client";

type Rider = { id: string; deliveryCodeId: string | null };

/** Put it in `AND: [mineWhere(me)]` so it never clashes with another OR */
export function mineWhere(me: Rider): Prisma.OrderWhereInput {
  const pinned: Prisma.OrderWhereInput = { assignedRider: { is: { riderId: me.id } } };
  return me.deliveryCodeId ? { OR: [pinned, { assignedRider: { is: null }, deliveryCodeId: me.deliveryCodeId }] } : pinned;
}

/** The same rule for orders already loaded */
export const isMine = (me: Rider, o: { deliveryCodeId: string | null; assignedRider: { riderId: string } | null }) =>
  o.assignedRider ? o.assignedRider.riderId === me.id : !!me.deliveryCodeId && o.deliveryCodeId === me.deliveryCodeId;
