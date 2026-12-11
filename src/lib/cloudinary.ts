// src/lib/cloudinary.ts
// Signed Cloudinary uploads using the API key + secret (no upload preset).
import { createHash } from "node:crypto";

export type CloudinaryAsset = {
  secure_url: string;
  public_id: string;
  format?: string;
  width?: number;
  height?: number;
  bytes?: number;
};

function config() {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;
  const key = process.env.CLOUDINARY_API_KEY;
  const secret = process.env.CLOUDINARY_API_SECRET;
  const folder = process.env.CLOUDINARY_FOLDER || "medixo";
  if (!cloud || !key || !secret) {
    throw new Error("Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET");
  }
  return { cloud, key, secret, folder };
}

export function cloudinaryConfigured() {
  return Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
}

// Cloudinary signature: sorted "key=value" pairs joined by "&", followed by the API secret, SHA-1.
function sign(params: Record<string, string | number>, secret: string) {
  const payload = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
  return createHash("sha1").update(payload + secret).digest("hex");
}

export async function uploadToCloudinary(file: Buffer, fileName: string, mimeType: string): Promise<CloudinaryAsset> {
  const { cloud, key, secret, folder } = config();
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { folder, timestamp };

  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(file)], { type: mimeType }), fileName);
  form.append("api_key", key);
  form.append("timestamp", String(timestamp));
  form.append("folder", folder);
  form.append("signature", sign(params, secret));

  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/image/upload`, { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `Cloudinary upload failed (${res.status})`);
  return data as CloudinaryAsset;
}

export async function deleteFromCloudinary(publicId: string) {
  const { cloud, key, secret } = config();
  const timestamp = Math.floor(Date.now() / 1000);
  const params = { invalidate: "true", public_id: publicId, timestamp };

  const form = new FormData();
  form.append("public_id", publicId);
  form.append("invalidate", "true");
  form.append("api_key", key);
  form.append("timestamp", String(timestamp));
  form.append("signature", sign(params, secret));

  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/image/destroy`, { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.result !== "ok" && data.result !== "not found")) {
    throw new Error(data?.error?.message || `Cloudinary delete failed (${res.status})`);
  }
}

// Reads the public_id out of a Cloudinary delivery URL, e.g.
// https://res.cloudinary.com/demo/image/upload/v1712/medixo/abc.jpg -> medixo/abc
export function publicIdFromUrl(url: string): string | null {
  const match = url.match(/res\.cloudinary\.com\/[^/]+\/image\/upload\/(?:[^/]*,[^/]*\/)*(?:v\d+\/)?(.+?)(?:\.[a-z0-9]+)?$/i);
  return match ? decodeURIComponent(match[1]) : null;
}
