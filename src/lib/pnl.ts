// src/lib/pnl.ts — Profit & loss: one calculation used by the dashboard and Reports > Profit & loss.
//
// All money is counted in paisa (whole numbers) and turned into taka only at the end, so every total
// is exactly the sum of its rows.
//
// What counts where (all days are Bangladesh days):
//   Orders placed      orders whose order date is in the period, cancelled ones left out: ordered value
//                      (price × qty) and payable (their invoice totals, offers included — what the customer sees)
//   Delivered (sale)   DELIVERED / RETURNED orders whose delivery date is in the period.
//                      Each line is split into what happened to its boxes (see lib/invoice.ts):
//                        kept          the shop kept and pays for them        → sale
//                        returned      the shop sent them back (its choice)   → lost sale
//                        faultReturn   sent back because of our mistake       → lost sale
//                        missing       left out while packing (our mistake)   → lost sale (boxes stay in stock)
//                        short         we could not buy them                  → lost sale
//   Discounts          order offer, personal order offer (taken after it) and monthly offer are shared over the lines by the value each line keeps
//                      (exact to the paisa); a personal product offer belongs to its own line.
//                      Rounding to whole taka is an order-level line of its own.
//   Net sale           the saved invoice totals (what the shops owe) = kept value − discounts ± rounding
//   Cost of sale       kept boxes × buying cost per box FIXED at delivery (OrderItem.unitCost = the product's
//                      moving average when it was delivered; see lib/avg-cost.ts) — it never changes later
//   Profit             net sale − cost of sale  (negative = loss)
//   Cancelled          CANCELLED orders whose order date is in the period, at the ordered price
//   Purchased          supplier receipts (procurement boards, incl. exchanges) + manual purchases in the period
//                      = goods received − goods sent back to suppliers (purchase return)
//   Actual sale        what shops really paid for: net sale − dues left + older dues paid (lib/money-flow.ts).
//                      Only without a route filter: a payment belongs to a shop, not to a route.
//   Collected          payments recorded in the period (cash + bank)
//   Open orders        placed in the period, not delivered yet: expected sale, discount, cost and profit
//                      (counted as sale only once delivered)
import { prisma } from "./prisma";
import { calcInvoicePaisa, keptQty, termsOf, toPaisa, toTaka } from "./invoice";
import { dueByCustomer } from "./payments";
import { dhakaDayKey } from "./dhaka-time";
import { moneyFlow } from "./money-flow";

const OFFSET = 6 * 3600e3;
const DAY = 864e5;


export class PnlError extends Error {
  status = 400;
}

/** "2026-12-15" (Dhaka) → that day's start as a real moment */
function dayStart(key: string, what: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new PnlError(`${what} must look like 2026-12-01.`);
  const [y, m, d] = key.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d) - OFFSET;
  if (Number.isNaN(t) || dhakaDayKey(new Date(t)) !== key) throw new PnlError(`${what} is not a real date.`);
  return new Date(t);
}

/** from / to are whole Dhaka days, both included. Default: the last 30 days up to today. */
export function pnlPeriod(fromQ?: string, toQ?: string, daysQ?: string) {
  const today = dhakaDayKey(new Date());
  const to = new Date(dayStart(toQ || today, "To").getTime() + DAY);
  let from: Date;
  if (fromQ) from = dayStart(fromQ, "From");
  else {
    const days = daysQ ? Number(daysQ) : 30;
    if (!Number.isInteger(days) || days < 1 || days > 366) throw new PnlError("Days: 1 to 366.");
    from = new Date(to.getTime() - days * DAY);
  }
  if (from >= to) throw new PnlError("From must be on or before To.");
  if (to.getTime() - from.getTime() > 366 * DAY) throw new PnlError("Choose at most one year.");
  const days: string[] = [];
  for (let t = from.getTime(); t < to.getTime(); t += DAY) days.push(dhakaDayKey(new Date(t)));
  return { from, to, days };
}

/** Splits `total` paisa over `weights` in proportion, exactly (largest remainder). */
export function share(total: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + w, 0);
  if (!total || !sum) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map((r) => Math.floor(r));
  let left = total - out.reduce((s, v) => s + v, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) out[order[k][1]]++;
  return out;
}

const zero = () => ({
  keptQty: 0, kept: 0, offer: 0, personalOrder: 0, monthly: 0, personal: 0, net: 0, cost: 0,
  returnedQty: 0, returned: 0, faultQty: 0, fault: 0, missingQty: 0, missing: 0, shortQty: 0, short: 0,
  cancelledQty: 0, cancelled: 0, orderedQty: 0, ordered: 0, purchasedQty: 0, purchased: 0,
  // orders placed in the period and not delivered yet (PENDING / PROCESSING / SHIPPED): what they will bring
  openQty: 0, openSale: 0, openDiscount: 0, openNet: 0, openCost: 0,
});
type ProductAcc = ReturnType<typeof zero> & { estimatedQty: number; openEstimatedQty: number };

const dayZero = () => ({
  ordersCount: 0, ordersValue: 0, ordersPayable: 0, deliveredCount: 0, sale: 0, discount: 0, net: 0, cost: 0, profit: 0,
  lossFromProducts: 0, returns: 0, missing: 0, short: 0, cancelled: 0, cancelledCount: 0, purchased: 0, collected: 0,
});

/** one line of "profit by customer / category / company" */
const groupZero = () => ({ qty: 0, sale: 0, discount: 0, net: 0, cost: 0, profit: 0, returns: 0, estimated: false });

/** routeQ: a delivery route id to see only that route's orders ("none" = orders without a route) */
export async function profitAndLoss(fromQ?: string, toQ?: string, daysQ?: string, routeQ?: string) {
  const { from, to, days } = pnlPeriod(fromQ, toQ, daysQ);
  const route = routeQ ? { deliveryCodeId: routeQ === "none" ? null : routeQ } : {};
  const lineSel = {
    productId: true, quantity: true, price: true, shortQuantity: true, missingQuantity: true,
    returnedQuantity: true, faultReturnQuantity: true, extraDiscountPercent: true, costPrice: true,
    unitCost: true, unitCostEstimated: true,
  } as const;
  const orderSel = {
    id: true, status: true, orderDate: true, deliveredAt: true, updatedAt: true, deliveryDate: true, userId: true,
    offerPercent: true, offerMinAmount: true, bonusPercent: true, personalPercent: true, personalMinAmount: true, totalAmount: true,
    deliveryCodeId: true, items: { select: lineSel },
  } as const;

  const [placed, completedRaw, payments, supplierIn, manualIn] = await Promise.all([
    prisma.order.findMany({ where: { orderDate: { gte: from, lt: to }, ...route }, select: orderSel }),
    // delivered / returned: date = deliveredAt; older rows without it use their last change
    prisma.order.findMany({
      where: {
        status: { in: ["DELIVERED", "RETURNED"] },
        ...route,
        OR: [{ deliveredAt: { gte: from, lt: to } }, { deliveredAt: null, updatedAt: { gte: from, lt: to } }],
      },
      select: orderSel,
    }),
    prisma.payment.findMany({ where: { createdAt: { gte: from, lt: to }, method: { not: "OPENING" } }, select: { amount: true, createdAt: true, method: true } }),
    prisma.$queryRaw<{ productId: string; createdAt: Date; quantity: number; amount: string }[]>`
      SELECT pi."productId", e."createdAt", e.quantity, e.amount::text AS amount
      FROM "SupplierEntry" e
      JOIN "SupplierOffer" o ON o.id = e."offerId"
      JOIN "ProcurementItem" pi ON pi.id = o."itemId"
      WHERE e.quantity IS NOT NULL AND e."createdAt" >= ${from} AND e."createdAt" < ${to}`,
    prisma.purchaseItem.findMany({
      where: { purchase: { purchaseDate: { gte: from, lt: to } } },
      select: { productId: true, quantity: true, costPrice: true, purchase: { select: { purchaseDate: true } } },
    }),
  ]);
  const completed = completedRaw.filter((o) => {
    const d = o.deliveredAt ?? o.updatedAt;
    return d >= from && d < to;
  });

  const productIds = new Set<string>();
  for (const o of [...placed, ...completed]) for (const l of o.items) productIds.add(l.productId);
  for (const r of supplierIn) productIds.add(r.productId);
  for (const r of manualIn) productIds.add(r.productId);
  const [products, codes] = await Promise.all([
    prisma.product.findMany({
      where: { id: { in: [...productIds] } },
      select: { id: true, name: true, sku: true, category: true, costPrice: true, avgCost: true, generic: { select: { name: true } }, brand: { select: { name: true } } },
    }),
    prisma.deliveryCode.findMany({ select: { id: true, code: true, areas: { select: { name: true } } } }),
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  /** buying cost per box right now (for lines not delivered yet): moving average, else saved cost price */
  const costNow = (l: { productId: string; costPrice: number | null }) => {
    const p = productById.get(l.productId);
    if (p?.avgCost != null) return { cost: p.avgCost, estimated: false };
    return { cost: p?.costPrice || l.costPrice || 0, estimated: true };
  };

  const P = new Map<string, ProductAcc>();
  const prod = (id: string) => {
    let a = P.get(id);
    if (!a) P.set(id, (a = { ...zero(), estimatedQty: 0, openEstimatedQty: 0 }));
    return a;
  };
  const D = new Map(days.map((d) => [d, dayZero()]));
  const day = (d: Date) => D.get(dhakaDayKey(d));

  type AreaAcc = { orders: number; ordersValue: number; ordersPayable: number; delivered: number; net: number; profit: number; returns: number; shops: Set<string> };
  const A = new Map<string, AreaAcc>();
  const area = (id: string | null) => {
    const k = id ?? "none";
    let a = A.get(k);
    if (!a) A.set(k, (a = { orders: 0, ordersValue: 0, ordersPayable: 0, delivered: 0, net: 0, profit: 0, returns: 0, shops: new Set() }));
    return a;
  };

  type ShopAcc = ReturnType<typeof groupZero> & { orders: number; ordersPayable: number; delivered: number };
  const C = new Map<string, ShopAcc>();
  const shop = (id: string) => {
    let a = C.get(id);
    if (!a) C.set(id, (a = { ...groupZero(), orders: 0, ordersPayable: 0, delivered: 0 }));
    return a;
  };

  const T = {
    ordersCount: 0, ordersValue: 0, ordersPayable: 0, shopsOrdered: new Set<string>(),
    deliveredCount: 0, returnedOrders: 0,
    kept: 0, offer: 0, personalOrder: 0, monthly: 0, personal: 0, round: 0, net: 0, cost: 0, costEstimated: 0,
    returned: 0, fault: 0, missing: 0, short: 0, cancelled: 0, cancelledCount: 0,
    purchased: 0, purchasedQty: 0, purchaseReturn: 0, collected: 0, collectedCash: 0, collectedBank: 0,
    gross: 0, // ordered value of delivered/returned orders (kept + every lost part)
    openOrders: 0, openSale: 0, openDiscount: 0, openRound: 0, openNet: 0, openCost: 0,
  };

  // ---- orders placed / cancelled (by order date)
  for (const o of placed) {
    const value = o.items.reduce((s, l) => s + toPaisa(l.price) * l.quantity, 0);
    const d = day(o.orderDate);
    // what the shop pays for it (offers and rounding included): the same number the customer sees
    const payable = toPaisa(o.totalAmount);
    if (o.status === "CANCELLED") {
      T.cancelled += value;
      T.cancelledCount++;
      if (d) { d.cancelled += value; d.cancelledCount++; }
      for (const l of o.items) {
        const p = prod(l.productId);
        p.cancelledQty += l.quantity;
        p.cancelled += toPaisa(l.price) * l.quantity;
      }
      continue; // a cancelled order is not an order placed
    }
    T.ordersCount++;
    T.ordersValue += value;
    T.ordersPayable += payable;
    T.shopsOrdered.add(o.userId);
    if (d) { d.ordersCount++; d.ordersValue += value; d.ordersPayable += payable; }
    const ar = area(o.deliveryCodeId);
    ar.orders++;
    ar.ordersValue += value;
    ar.ordersPayable += payable;
    ar.shops.add(o.userId);
    for (const l of o.items) {
      const p = prod(l.productId);
      p.orderedQty += l.quantity;
      p.ordered += toPaisa(l.price) * l.quantity;
    }
    const sh = shop(o.userId);
    sh.orders++;
    sh.ordersPayable += payable;
  }

  // ---- deliveries (by delivery date)
  for (const o of completed) {
    const inv = calcInvoicePaisa(o.items, termsOf(o));
    const d = day(o.deliveredAt ?? o.updatedAt);
    const ar = area(o.deliveryCodeId);
    if (o.status === "DELIVERED") T.deliveredCount++;
    else T.returnedOrders++;
    if (d && o.status === "DELIVERED") d.deliveredCount++;
    const keptValues = o.items.map((l) => toPaisa(l.price) * keptQty(l));
    const offerShare = share(inv.offerDiscount, keptValues);
    const monthlyShare = share(inv.bonusDiscount, keptValues);
    const personalOrderShare = share(inv.personalDiscount, keptValues);
    // The saved invoice total is what the shop owes (dues use it), so the sale is always that number.
    // Rounding to whole taka (and any older difference) is an order-level line, not a product's.
    const total = o.status === "DELIVERED" ? toPaisa(o.totalAmount) : 0;
    const round = total - inv.beforeRound;
    T.round += round;
    T.net += total;
    ar.delivered++;
    ar.net += total;
    if (d) { d.net += total; d.discount += inv.discount; d.sale += inv.billed; }
    let orderProfit = round;
    const sh = shop(o.userId);
    if (o.status === "DELIVERED") sh.delivered++;
    sh.sale += inv.billed;
    sh.discount += inv.discount;
    sh.net += total;
    o.items.forEach((l, i) => {
      const price = toPaisa(l.price);
      const kept = keptQty(l);
      const p = prod(l.productId);
      const personal = l.extraDiscountPercent > 0 ? Math.round((price * kept * l.extraDiscountPercent) / 100) : 0;
      const net = keptValues[i] - offerShare[i] - personalOrderShare[i] - monthlyShare[i] - personal;
      // cost fixed at delivery; an old line without one (should not happen) uses today's cost
      const fixed = l.unitCost !== null ? { cost: l.unitCost, estimated: l.unitCostEstimated } : costNow(l);
      const cost = toPaisa(kept * fixed.cost);
      if (fixed.estimated && kept) { p.estimatedQty += kept; T.costEstimated += cost; }
      p.keptQty += kept; p.kept += keptValues[i];
      p.offer += offerShare[i]; p.personalOrder += personalOrderShare[i]; p.monthly += monthlyShare[i]; p.personal += personal;
      p.net += net; p.cost += cost;
      p.returnedQty += l.returnedQuantity; p.returned += price * l.returnedQuantity;
      p.faultQty += l.faultReturnQuantity; p.fault += price * l.faultReturnQuantity;
      p.missingQty += l.missingQuantity; p.missing += price * l.missingQuantity;
      p.shortQty += l.shortQuantity; p.short += price * l.shortQuantity;
      T.kept += keptValues[i]; T.offer += offerShare[i]; T.personalOrder += personalOrderShare[i]; T.monthly += monthlyShare[i]; T.personal += personal;
      T.cost += cost;
      T.gross += price * l.quantity;
      T.returned += price * l.returnedQuantity;
      T.fault += price * l.faultReturnQuantity;
      T.missing += price * l.missingQuantity;
      T.short += price * l.shortQuantity;
      ar.returns += price * (l.returnedQuantity + l.faultReturnQuantity);
      sh.qty += kept;
      sh.cost += cost;
      sh.returns += price * (l.returnedQuantity + l.faultReturnQuantity);
      if (fixed.estimated && kept) sh.estimated = true;
      const lineProfit = net - cost;
      orderProfit += lineProfit;
      if (d) {
        d.cost += cost;
        if (lineProfit < 0) d.lossFromProducts += -lineProfit;
        d.returns += price * (l.returnedQuantity + l.faultReturnQuantity);
        d.missing += price * l.missingQuantity;
        d.short += price * l.shortQuantity;
      }
    });
    ar.profit += orderProfit;
    sh.profit += orderProfit;
    if (d) d.profit += orderProfit;
  }

  // ---- open orders (placed in the period, not delivered yet): expected sale, discount, cost and profit.
  // Same split as a delivery: every discount is shared over the products by value (the same % off each).
  for (const o of placed) {
    if (!["PENDING", "PROCESSING", "SHIPPED"].includes(o.status)) continue;
    const inv = calcInvoicePaisa(o.items, termsOf(o));
    const vals = o.items.map((l) => toPaisa(l.price) * keptQty(l));
    const offerS = share(inv.offerDiscount, vals);
    const personalS = share(inv.personalDiscount, vals);
    const monthlyS = share(inv.bonusDiscount, vals);
    const total = toPaisa(o.totalAmount);
    T.openOrders++;
    T.openSale += inv.billed;
    T.openDiscount += inv.discount;
    T.openRound += total - inv.beforeRound;
    T.openNet += total;
    o.items.forEach((l, i) => {
      const kept = keptQty(l);
      const price = toPaisa(l.price);
      const p = prod(l.productId);
      const extra = l.extraDiscountPercent > 0 ? Math.round((price * kept * l.extraDiscountPercent) / 100) : 0;
      const disc = offerS[i] + personalS[i] + monthlyS[i] + extra;
      // not delivered yet: today's moving average (it is fixed when the order is delivered)
      const now = costNow(l);
      const cost = toPaisa(kept * now.cost);
      if (now.estimated && kept) p.openEstimatedQty += kept;
      p.openQty += kept;
      p.openSale += vals[i];
      p.openDiscount += disc;
      p.openNet += vals[i] - disc;
      p.openCost += cost;
      T.openCost += cost;
    });
  }

  // ---- purchases
  for (const r of supplierIn) {
    const amt = toPaisa(Number(r.amount));
    const p = prod(r.productId);
    p.purchasedQty += r.quantity; p.purchased += amt;
    T.purchased += amt; T.purchasedQty += r.quantity;
    if (amt < 0) T.purchaseReturn -= amt;
    const d = day(r.createdAt);
    if (d) d.purchased += amt;
  }
  for (const r of manualIn) {
    const amt = toPaisa(r.costPrice) * r.quantity;
    const p = prod(r.productId);
    p.purchasedQty += r.quantity; p.purchased += amt;
    T.purchased += amt; T.purchasedQty += r.quantity;
    const d = day(r.purchase.purchaseDate);
    if (d) d.purchased += amt;
  }

  // ---- money collected
  for (const p of payments) {
    const amt = toPaisa(p.amount);
    T.collected += amt;
    if (p.method === "CASH") T.collectedCash += amt;
    else T.collectedBank += amt;
    const d = day(p.createdAt);
    if (d) d.collected += amt;
  }

  // ---- due now, per route (a shop's route = the route of its latest order, same as Admin > Dues)
  const dues = await dueByCustomer(prisma);
  const owing = [...dues].filter(([, v]) => v > 0);
  const latest = owing.length
    ? await prisma.order.findMany({
        where: { userId: { in: owing.map(([id]) => id) } },
        orderBy: [{ orderDate: "desc" }],
        distinct: ["userId"],
        select: { userId: true, deliveryCodeId: true },
      })
    : [];
  const routeOfShop = new Map(latest.map((l) => [l.userId, l.deliveryCodeId]));
  const dueByRoute = new Map<string, { due: number; shops: number }>();
  let dueTotal = 0;
  for (const [userId, v] of owing) {
    const k = routeOfShop.get(userId) ?? "none";
    const r = dueByRoute.get(k) ?? { due: 0, shops: 0 };
    r.due += toPaisa(v);
    r.shops++;
    dueByRoute.set(k, r);
    dueTotal += toPaisa(v);
  }

  const flow = routeQ ? null : await moneyFlow(days[0], to);

  // ---- shape the answer (taka)
  const t = toTaka;
  const profit = T.net - T.cost;
  const discount = T.offer + T.personalOrder + T.monthly + T.personal;
  const productRows = [...P.entries()]
    .map(([id, a]) => {
      const info = productById.get(id);
      const pr = a.net - a.cost;
      return {
        productId: id,
        name: info?.name ?? "(deleted product)",
        sku: info?.sku ?? null,
        generic: info?.generic?.name ?? null,
        brand: info?.brand?.name ?? null,
        category: info?.category ?? null,
        orderedQty: a.orderedQty, ordered: t(a.ordered),
        soldQty: a.keptQty, sale: t(a.kept),
        offerDiscount: t(a.offer), personalOrderDiscount: t(a.personalOrder), monthlyDiscount: t(a.monthly), personalDiscount: t(a.personal),
        discount: t(a.offer + a.personalOrder + a.monthly + a.personal),
        netSale: t(a.net),
        // buying cost per box now (moving average), null = never bought in our records
        avgCostNow: info?.avgCost ?? null,
        cost: t(a.cost),
        costEstimated: a.estimatedQty > 0,
        profit: t(pr),
        margin: a.net ? Math.round((pr / a.net) * 1000) / 10 : null,
        returnedQty: a.returnedQty, returned: t(a.returned),
        faultQty: a.faultQty, fault: t(a.fault),
        missingQty: a.missingQty, missing: t(a.missing),
        shortQty: a.shortQty, short: t(a.short),
        cancelledQty: a.cancelledQty, cancelled: t(a.cancelled),
        purchasedQty: a.purchasedQty, purchased: t(a.purchased),
        openQty: a.openQty, openSale: t(a.openSale), openDiscount: t(a.openDiscount), openNetSale: t(a.openNet),
        openCost: t(a.openCost), openProfit: t(a.openNet - a.openCost), openCostEstimated: a.openEstimatedQty > 0,
      };
    })
    .sort((x, y) => y.netSale - x.netSale || x.name.localeCompare(y.name));

  // ---- by category and by company: the product rows added up
  const groupBy = (keyOf: (productId: string) => string | null) => {
    const G = new Map<string | null, ReturnType<typeof groupZero> & { products: number }>();
    for (const [id, a] of P) {
      if (!a.keptQty && !a.returned && !a.fault) continue;
      const k = keyOf(id);
      let g = G.get(k);
      if (!g) G.set(k, (g = { ...groupZero(), products: 0 }));
      g.products++;
      g.qty += a.keptQty;
      g.sale += a.kept;
      g.discount += a.offer + a.personalOrder + a.monthly + a.personal;
      g.net += a.net;
      g.cost += a.cost;
      g.profit += a.net - a.cost;
      g.returns += a.returned + a.fault;
      if (a.estimatedQty > 0) g.estimated = true;
    }
    return [...G.entries()].map(([name, g]) => ({ name, products: g.products, ...groupOut(g) })).sort((x, y) => y.profit - x.profit);
  };
  const groupOut = (g: ReturnType<typeof groupZero>) => ({
    qty: g.qty, sale: t(g.sale), discount: t(g.discount), netSale: t(g.net), cost: t(g.cost), profit: t(g.profit),
    margin: g.net ? Math.round((g.profit / g.net) * 1000) / 10 : null,
    returns: t(g.returns), costEstimated: g.estimated,
  });
  const people = await prisma.user.findMany({ where: { id: { in: [...C.keys()] } }, select: { id: true, name: true, shopName: true, phone: true } });
  const personById = new Map(people.map((u) => [u.id, u]));
  const customers = [...C.entries()]
    .map(([userId, a]) => {
      const u = personById.get(userId);
      return {
        userId, name: u?.name ?? "", shopName: u?.shopName ?? null, phone: u?.phone ?? "",
        orders: a.orders, ordersPayable: t(a.ordersPayable), deliveredOrders: a.delivered,
        ...groupOut(a),
        /** what the shop owes now (below 0 = paid in advance) */
        dueNow: dues.get(userId) ?? 0,
      };
    })
    .sort((x, y) => y.profit - x.profit);

  const codeById = new Map(codes.map((c) => [c.id, c]));
  const areaKeys = new Set([...A.keys(), ...dueByRoute.keys()]);
  const areas = [...areaKeys]
    .map((k) => {
      const a = A.get(k);
      const c = codeById.get(k);
      const due = dueByRoute.get(k);
      return {
        routeId: k === "none" ? null : k,
        route: c ? c.code : "No route",
        areas: c ? c.areas.map((x) => x.name) : [],
        orders: a?.orders ?? 0,
        ordersValue: t(a?.ordersValue ?? 0),
        ordersPayable: t(a?.ordersPayable ?? 0),
        shops: a?.shops.size ?? 0,
        delivered: a?.delivered ?? 0,
        netSale: t(a?.net ?? 0),
        profit: t(a?.profit ?? 0),
        returns: t(a?.returns ?? 0),
        due: t(due?.due ?? 0),
        dueShops: due?.shops ?? 0,
      };
    })
    .sort((x, y) => y.ordersValue - x.ordersValue || y.due - x.due);

  return {
    period: { from: days[0], to: days[days.length - 1], days: days.length, route: routeQ ?? null },
    routes: codes.map((c) => ({ id: c.id, code: c.code, areas: c.areas.map((a) => a.name) })).sort((a, b) => a.code.localeCompare(b.code)),
    summary: {
      ordersCount: T.ordersCount,
      ordersValue: t(T.ordersValue),
      ordersPayable: t(T.ordersPayable),
      shopsOrdered: T.shopsOrdered.size,
      deliveredOrders: T.deliveredCount,
      fullyReturnedOrders: T.returnedOrders,
      grossDelivered: t(T.gross),
      sale: t(T.kept),
      offerDiscount: t(T.offer),
      personalOrderDiscount: t(T.personalOrder),
      monthlyDiscount: t(T.monthly),
      personalDiscount: t(T.personal),
      discount: t(discount),
      rounding: t(T.round),
      netSale: t(T.net),
      cost: t(T.cost),
      costEstimated: t(T.costEstimated),
      profit: t(profit),
      margin: T.net ? Math.round((profit / T.net) * 1000) / 10 : null,
      lossFromProducts: t(productRows.filter((r) => r.profit < 0).reduce((s, r) => s + toPaisa(-r.profit), 0)),
      profitFromProducts: t(productRows.filter((r) => r.profit > 0).reduce((s, r) => s + toPaisa(r.profit), 0)),
      customerReturns: t(T.returned),
      faultReturns: t(T.fault),
      missing: t(T.missing),
      short: t(T.short),
      cancelled: t(T.cancelled),
      cancelledOrders: T.cancelledCount,
      lostSale: t(T.returned + T.fault + T.missing + T.short + T.cancelled),
      purchased: t(T.purchased),
      purchasedQty: T.purchasedQty,
      purchaseIn: t(T.purchased + T.purchaseReturn),
      purchaseReturn: t(T.purchaseReturn),
      // null with a route filter (payments are not tied to a route)
      actualSale: flow && t(flow.actualSale),
      dueAdded: flow && t(flow.dueAdded),
      dueCollected: flow && t(flow.dueCollected),
      advanceChange: flow && t(flow.advanceChange),
      collected: t(T.collected),
      collectedCash: t(T.collectedCash),
      collectedBank: t(T.collectedBank),
      dueNow: t(dueTotal),
      dueShops: owing.length,
      // not delivered yet (placed in the period): what they will bring when delivered as ordered
      openOrders: T.openOrders,
      openSale: t(T.openSale),
      openDiscount: t(T.openDiscount),
      openRounding: t(T.openRound),
      openNetSale: t(T.openNet),
      openCost: t(T.openCost),
      openProfit: t(T.openNet - T.openCost),
    },
    daily: [...D.entries()].map(([date, d]) => ({
      date,
      ordersCount: d.ordersCount,
      ordersValue: t(d.ordersValue),
      ordersPayable: t(d.ordersPayable),
      deliveredOrders: d.deliveredCount,
      sale: t(d.sale),
      discount: t(d.discount),
      netSale: t(d.net),
      cost: t(d.cost),
      profit: t(d.profit),
      lossFromProducts: t(d.lossFromProducts),
      returns: t(d.returns),
      missing: t(d.missing),
      short: t(d.short),
      cancelled: t(d.cancelled),
      cancelledOrders: d.cancelledCount,
      purchased: t(d.purchased),
      collected: t(d.collected),
      actualSale: flow && t(flow.daily.get(date) ?? 0),
    })),
    products: productRows,
    customers,
    categories: groupBy((id) => productById.get(id)?.category ?? null),
    companies: groupBy((id) => productById.get(id)?.brand?.name ?? null),
    areas,
  };
}
