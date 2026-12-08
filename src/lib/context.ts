import { AsyncLocalStorage } from "node:async_hooks";
export type Actor = { id: string; name: string; email: string; role: "ADMIN" | "SHOP_OWNER" | "DELIVERY_BOY"; deliveryCodeId: string | null };
export const currentUser = new AsyncLocalStorage<Actor | null>();
export async function getServerSession() {
  const user = currentUser.getStore();
  return user ? { user } : null;
}
