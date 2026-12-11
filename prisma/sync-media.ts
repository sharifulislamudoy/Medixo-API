// prisma/sync-media.ts
// Adds every image already used on the site (products, advertisements, promotion modal)
// to the media library, so old uploads also show up in the Media Library modal.
//
//   npm run media:sync
import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { publicIdFromUrl } from "../src/lib/cloudinary";

const prisma = new PrismaClient();

async function main() {
  const [products, ads, promos] = await Promise.all([
    prisma.product.findMany({ select: { image: true }, distinct: ["image"] }),
    prisma.advertisement.findMany({ select: { imageUrl: true, detailImage: true } }),
    prisma.promotionModal.findMany({ select: { imageUrl: true } }),
  ]);

  const urls = new Set<string>();
  products.forEach((p) => urls.add(p.image));
  ads.forEach((a) => { urls.add(a.imageUrl); if (a.detailImage) urls.add(a.detailImage); });
  promos.forEach((p) => urls.add(p.imageUrl));

  const remote = [...urls].filter((u) => /^https?:\/\//i.test(u));
  const known = new Set((await prisma.media.findMany({ select: { url: true } })).map((m) => m.url));
  const usedPublicIds = new Set((await prisma.media.findMany({ select: { publicId: true } })).map((m) => m.publicId));

  const data = remote
    .filter((url) => !known.has(url))
    .map((url) => {
      let publicId = publicIdFromUrl(url);
      if (publicId && usedPublicIds.has(publicId)) publicId = null;
      if (publicId) usedPublicIds.add(publicId);
      const last = decodeURIComponent(url.split("?")[0].split("/").pop() || "image");
      return {
        url,
        publicId,
        fileName: last.replace(/\.[^.]+$/, "") || "image",
        format: last.includes(".") ? last.split(".").pop()!.toLowerCase() : null,
      };
    });

  if (data.length) await prisma.media.createMany({ data, skipDuplicates: true });
  console.log(`✅ Media library: ${data.length} existing images added (${remote.length} remote image URLs found)`);
}

main()
  .catch((e) => {
    console.error("❌", e instanceof Error ? e.message : e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
