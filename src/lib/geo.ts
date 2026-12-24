// src/lib/geo.ts — shop pins and distances.
import type { Prisma } from "@prisma/client";

export class GeoError extends Error {
  status = 400;
}

/** Bangladesh with a margin: a pin outside this is almost always a mistake (or lat / lng swapped). */
const BD = { minLat: 20.3, maxLat: 26.8, minLng: 87.9, maxLng: 92.8 };

export type Point = { lat: number; lng: number; accuracy?: number | null };

/** Checks a point sent by a phone or the map. Returns it cleaned (6 decimals ≈ 10 cm). */
export function cleanPoint(input: unknown): Point {
  const o = (input ?? {}) as Record<string, unknown>;
  const lat = Number(o.lat);
  const lng = Number(o.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new GeoError("Location is missing.");
  if (lat < BD.minLat || lat > BD.maxLat || lng < BD.minLng || lng > BD.maxLng)
    throw new GeoError("This location is outside Bangladesh. Check the pin.");
  const acc = o.accuracy == null || o.accuracy === "" ? null : Number(o.accuracy);
  return {
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
    accuracy: acc != null && Number.isFinite(acc) && acc >= 0 ? Math.round(acc) : null,
  };
}

/** Straight-line distance in metres (haversine). Roads are longer; this is for "how far" and "nearest". */
export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

/** Sets a shop's pin and writes the history line. source: SIGNUP | ADMIN | RIDER */
export async function setShopLocation(
  tx: Prisma.TransactionClient,
  userId: string,
  p: Point,
  source: "SIGNUP" | "ADMIN" | "RIDER",
  changedById: string | null,
  note?: string | null,
) {
  const shop = await tx.user.findUnique({ where: { id: userId }, select: { role: true, shopLat: true, shopLng: true } });
  if (!shop || shop.role !== "SHOP_OWNER") throw new GeoError("Shop not found.");
  await tx.user.update({
    where: { id: userId },
    data: { shopLat: p.lat, shopLng: p.lng, shopLocationAccuracy: p.accuracy ?? null, shopLocationAt: new Date() },
  });
  await tx.shopLocationChange.create({
    data: {
      userId, lat: p.lat, lng: p.lng, accuracy: p.accuracy ?? null,
      oldLat: shop.shopLat, oldLng: shop.shopLng, source, changedById, note: note?.trim().slice(0, 200) || null,
    },
  });
}
