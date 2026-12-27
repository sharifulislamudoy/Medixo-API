// src/locations/locations.controller.ts — shop pins, delivery men's live position, the admin live map.
//
// Admin
//   GET  admin/map                          shops with pins, delivery men (last position, next stop), pending suggestions
//   GET  admin/customers/:id/location       a shop's pin and its history
//   PUT  admin/customers/:id/location       set / move a shop's pin {lat, lng, accuracy?, note?}
//   GET  admin/location-requests            delivery men's "the shop is here" suggestions (PENDING first)
//   POST admin/location-requests/:id/approve | reject
// Delivery man
//   POST rider/location                     the app sends its position while it is open {lat, lng, accuracy?, heading?, speed?}
//   POST rider/location-requests            "the shop is here" {userId, lat, lng, accuracy?, note?}
// Customer sign-up saves the first pin (routes/register/handlers.ts).
import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Put, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { isMine, mineWhere } from "../lib/rider-orders";
import { prisma } from "../lib/prisma";
import { publish } from "../lib/realtime";
import { authenticate } from "../transport";
import { GeoError, cleanPoint, distanceM, setShopLocation } from "../lib/geo";

/** a delivery man's position older than this is shown as "not live" */
const LIVE_SECONDS = 120;

async function admin(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "ADMIN") throw new ForbiddenException();
  return u;
}
async function rider(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "DELIVERY_BOY") throw new ForbiddenException();
  const me = await prisma.user.findUnique({ where: { id: u.id }, select: { id: true, deliveryCodeId: true } });
  if (!me) throw new ForbiddenException();
  return me;
}
function geo<T>(fn: () => Promise<T>) {
  return fn().catch((e) => {
    if (e instanceof GeoError) throw new BadRequestException(e.message);
    throw e;
  });
}

@Controller()
export class LocationsController {
  /** Everything the live map shows. */
  @Get("admin/map")
  async map(@Req() req: Request) {
    await admin(req);
    const [shops, noPin, riders, shipped, pending] = await Promise.all([
      prisma.user.findMany({
        where: { role: "SHOP_OWNER", shopLat: { not: null }, shopLng: { not: null } },
        select: {
          id: true, name: true, shopName: true, phone: true, address: true, status: true,
          shopLat: true, shopLng: true, shopLocationAccuracy: true, shopLocationAt: true,
          deliveryCode: { select: { code: true } },
        },
      }),
      prisma.user.count({ where: { role: "SHOP_OWNER", status: "APPROVED", OR: [{ shopLat: null }, { shopLng: null }] } }),
      prisma.user.findMany({
        where: { role: "DELIVERY_BOY", status: "APPROVED" },
        select: { id: true, name: true, phone: true, deliveryCodeId: true, deliveryCode: { select: { code: true } }, riderLocation: true },
        orderBy: { name: "asc" },
      }),
      // out for delivery now
      prisma.order.findMany({
        where: { status: "SHIPPED" },
        select: { id: true, invoiceNo: true, deliveryCodeId: true, userId: true, totalAmount: true, customerShopName: true, customerName: true, assignedRider: { select: { riderId: true } } },
      }),
      prisma.locationRequest.count({ where: { status: "PENDING" } }),
    ]);
    const shopById = new Map(shops.map((s) => [s.id, s]));
    const shippedShops = new Set(shipped.map((o) => o.userId));
    const now = Date.now();

    return {
      shops: shops.map((s) => ({
        id: s.id, name: s.name, shopName: s.shopName, phone: s.phone, address: s.address, status: s.status,
        lat: s.shopLat, lng: s.shopLng, accuracy: s.shopLocationAccuracy, at: s.shopLocationAt,
        route: s.deliveryCode?.code ?? null, outForDelivery: shippedShops.has(s.id),
      })),
      shopsWithoutPin: noPin,
      riders: riders.map((r) => {
        const loc = r.riderLocation;
        const stops = shipped.filter((o) => isMine(r, o));
        const withPin = stops.map((o) => ({ o, s: shopById.get(o.userId) })).filter((x) => x.s);
        // next stop = the nearest shop still waiting (straight line); without a position, the first one
        let next: null | { orderId: string; invoiceNo: string; shopName: string; lat: number; lng: number; distanceM: number | null } = null;
        if (withPin.length) {
          const ranked = withPin
            .map(({ o, s }) => ({ o, s: s!, d: loc ? distanceM(loc, { lat: s!.shopLat!, lng: s!.shopLng! }) : null }))
            .sort((a, b) => (a.d ?? 0) - (b.d ?? 0));
          const n = ranked[0];
          next = { orderId: n.o.id, invoiceNo: n.o.invoiceNo, shopName: n.s.shopName || n.s.name, lat: n.s.shopLat!, lng: n.s.shopLng!, distanceM: n.d };
        }
        const age = loc ? Math.round((now - loc.updatedAt.getTime()) / 1000) : null;
        return {
          id: r.id, name: r.name, phone: r.phone, route: r.deliveryCode?.code ?? null,
          location: loc ? { lat: loc.lat, lng: loc.lng, accuracy: loc.accuracy, heading: loc.heading, speed: loc.speed, at: loc.updatedAt } : null,
          secondsAgo: age, live: age !== null && age <= LIVE_SECONDS,
          stopsLeft: stops.length, stopsWithoutPin: stops.length - withPin.length, next,
        };
      }),
      pendingRequests: pending,
      liveSeconds: LIVE_SECONDS,
    };
  }

  @Get("admin/customers/:id/location")
  async shopLocation(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const u = await prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, shopName: true, name: true, address: true, shopLat: true, shopLng: true, shopLocationAccuracy: true, shopLocationAt: true },
    });
    if (!u || u.role !== "SHOP_OWNER") throw new NotFoundException("Shop not found.");
    const history = await prisma.shopLocationChange.findMany({ where: { userId: id }, orderBy: { createdAt: "desc" }, take: 30 });
    const by = await prisma.user.findMany({ where: { id: { in: history.map((h) => h.changedById).filter((x): x is string => !!x) } }, select: { id: true, name: true } });
    const nameOf = new Map(by.map((b) => [b.id, b.name]));
    return {
      shop: { id: u.id, shopName: u.shopName, name: u.name, address: u.address },
      location: u.shopLat != null && u.shopLng != null ? { lat: u.shopLat, lng: u.shopLng, accuracy: u.shopLocationAccuracy, at: u.shopLocationAt } : null,
      history: history.map((h) => ({ ...h, changedBy: h.changedById ? nameOf.get(h.changedById) ?? null : null, movedM: h.oldLat != null && h.oldLng != null ? distanceM({ lat: h.oldLat, lng: h.oldLng }, h) : null })),
    };
  }

  @Put("admin/customers/:id/location")
  async setLocation(@Req() req: Request, @Param("id") id: string, @Body() b: { lat: number; lng: number; accuracy?: number; note?: string }) {
    const me = await admin(req);
    return geo(async () => {
      const p = cleanPoint(b);
      await prisma.$transaction((tx) => setShopLocation(tx, id, p, "ADMIN", me.id, b?.note));
      return { ok: true, location: p };
    });
  }

  @Get("admin/location-requests")
  async requests(@Req() req: Request, @Query("status") status?: string) {
    await admin(req);
    const rows = await prisma.locationRequest.findMany({
      where: status ? { status } : {},
      orderBy: [{ createdAt: "desc" }],
      take: 100,
      include: { user: { select: { id: true, shopName: true, name: true, address: true, phone: true, shopLat: true, shopLng: true } } },
    });
    const riders = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.riderId))] } }, select: { id: true, name: true } });
    const nameOf = new Map(riders.map((r) => [r.id, r.name]));
    return rows
      .sort((a, b) => Number(b.status === "PENDING") - Number(a.status === "PENDING"))
      .map((r) => ({
        ...r,
        riderName: nameOf.get(r.riderId) ?? null,
        // how far the suggestion is from the pin we have now
        fromCurrentM: r.user.shopLat != null && r.user.shopLng != null ? distanceM({ lat: r.user.shopLat, lng: r.user.shopLng }, r) : null,
      }));
  }

  @Post("admin/location-requests/:id/:action")
  async decide(@Req() req: Request, @Param("id") id: string, @Param("action") action: string) {
    const me = await admin(req);
    if (action !== "approve" && action !== "reject") throw new NotFoundException();
    return geo(() =>
      prisma.$transaction(async (tx) => {
        const r = await tx.locationRequest.findUnique({ where: { id } });
        if (!r) throw new NotFoundException("Suggestion not found.");
        if (r.status !== "PENDING") throw new BadRequestException("Already decided.");
        if (action === "approve") await setShopLocation(tx, r.userId, r, "RIDER", me.id, r.note ?? "Suggested by a delivery man");
        await tx.locationRequest.update({ where: { id }, data: { status: action === "approve" ? "APPROVED" : "REJECTED", decidedById: me.id, decidedAt: new Date() } });
        return { ok: true };
      }),
    );
  }

  /** The delivery app sends this every ~20 seconds while it is open (not when the phone is locked). */
  @Post("rider/location")
  async riderLocation(@Req() req: Request, @Body() b: { lat: number; lng: number; accuracy?: number; heading?: number; speed?: number }) {
    const me = await rider(req);
    return geo(async () => {
      const p = cleanPoint(b);
      const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
      const data = { lat: p.lat, lng: p.lng, accuracy: p.accuracy ?? null, heading: num(b?.heading), speed: num(b?.speed) };
      await prisma.riderLocation.upsert({ where: { riderId: me.id }, update: data, create: { riderId: me.id, ...data } });
      // admin live map moves at once (if live updates are set up)
      await publish("admin", "rider-location", { riderId: me.id, lat: data.lat, lng: data.lng, at: Date.now() });
      return { ok: true };
    });
  }

  /** At the door: "the shop is here". Only for a shop with an order of this delivery man's route. */
  @Post("rider/location-requests")
  async suggest(@Req() req: Request, @Body() b: { userId: string; lat: number; lng: number; accuracy?: number; note?: string }) {
    const me = await rider(req);
    return geo(async () => {
      const p = cleanPoint(b);
      if (!b?.userId) throw new BadRequestException("Shop not found.");
      const mine = await prisma.order.count({ where: { userId: b.userId, AND: [mineWhere(me)], status: { in: ["SHIPPED", "DELIVERED", "RETURNED"] } } });
      if (!mine) throw new ForbiddenException("This shop is not on your route.");
      const note = typeof b.note === "string" ? b.note.trim().slice(0, 200) || null : null;
      // one open suggestion per shop and delivery man: a new one replaces the old
      const open = await prisma.locationRequest.findFirst({ where: { userId: b.userId, riderId: me.id, status: "PENDING" } });
      const data = { lat: p.lat, lng: p.lng, accuracy: p.accuracy ?? null, note };
      const saved = open
        ? await prisma.locationRequest.update({ where: { id: open.id }, data: { ...data, createdAt: new Date() } })
        : await prisma.locationRequest.create({ data: { userId: b.userId, riderId: me.id, ...data } });
      return { ok: true, id: saved.id };
    });
  }
}
