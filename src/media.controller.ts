// src/media.controller.ts
// Admin media library: list, upload (multipart -> Cloudinary signed API), folders, delete.
import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException,
  Param, Post, Query, Req, UploadedFiles, UseInterceptors, ConflictException, BadGatewayException,
} from "@nestjs/common";
import { FilesInterceptor } from "@nestjs/platform-express";
import type { Request } from "express";
import { authenticate } from "./transport";
import { prisma } from "./lib/prisma";
import { ifTableExists } from "./lib/missing-table";
import { slugify } from "./lib/slugify";
import { deleteFromCloudinary, uploadToCloudinary } from "./lib/cloudinary";

type UploadedFile = { originalname: string; mimetype: string; size: number; buffer: Buffer };

const MAX_FILE_MB = 10;
const MAX_FILES = 20;
const PAGE_SIZE = 25;

async function requireAdmin(req: Request) {
  const user = await authenticate(req);
  if (user.role !== "ADMIN") throw new ForbiddenException();
  return user;
}

// How many places use each URL (product image, advertisement image/detail image, promotion image, manufacturer logo).
async function usageFor(urls: string[]) {
  const usage = new Map<string, number>(urls.map((u) => [u, 0]));
  if (!urls.length) return usage;
  const add = (url: string | null, count: number) => {
    if (url && usage.has(url)) usage.set(url, (usage.get(url) || 0) + count);
  };
  const [products, adImages, adDetails, promos, logos] = await Promise.all([
    prisma.product.groupBy({ by: ["image"], where: { image: { in: urls } }, _count: { _all: true } }),
    prisma.advertisement.groupBy({ by: ["imageUrl"], where: { imageUrl: { in: urls } }, _count: { _all: true } }),
    prisma.advertisement.groupBy({ by: ["detailImage"], where: { detailImage: { in: urls } }, _count: { _all: true } }),
    prisma.promotionModal.groupBy({ by: ["imageUrl"], where: { imageUrl: { in: urls } }, _count: { _all: true } }),
    ifTableExists(() => prisma.brandLogo.findMany({ where: { url: { in: urls } }, select: { url: true } }), []),
  ]);
  products.forEach((r) => add(r.image, r._count._all));
  adImages.forEach((r) => add(r.imageUrl, r._count._all));
  adDetails.forEach((r) => add(r.detailImage, r._count._all));
  promos.forEach((r) => add(r.imageUrl, r._count._all));
  logos.forEach((r) => add(r.url, 1));
  return usage;
}

async function breadcrumbFor(folderId: string | null) {
  const trail: { id: string; name: string }[] = [];
  let current = folderId;
  while (current && trail.length < 20) {
    const folder = await prisma.mediaFolder.findUnique({ where: { id: current }, select: { id: true, name: true, parentId: true } });
    if (!folder) throw new NotFoundException("Folder not found");
    trail.unshift({ id: folder.id, name: folder.name });
    current = folder.parentId;
  }
  return trail;
}

@Controller("admin/media")
export class MediaController {
  // GET /api/admin/media?folderId=&q=&page=1&limit=25
  @Get()
  async list(@Req() req: Request, @Query("folderId") folderIdRaw?: string, @Query("q") q?: string,
    @Query("page") pageRaw?: string, @Query("limit") limitRaw?: string) {
    await requireAdmin(req);
    const folderId = folderIdRaw || null;
    const page = Math.max(1, parseInt(pageRaw || "1", 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(limitRaw || String(PAGE_SIZE), 10) || PAGE_SIZE));
    const search = (q || "").trim();

    const where = {
      folderId,
      ...(search ? { fileName: { contains: search, mode: "insensitive" as const } } : {}),
    };

    const [breadcrumb, folders, total, items] = await Promise.all([
      breadcrumbFor(folderId),
      prisma.mediaFolder.findMany({
        where: { parentId: folderId, ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}) },
        orderBy: { name: "asc" },
        select: { id: true, name: true, _count: { select: { media: true, children: true } } },
      }),
      prisma.media.count({ where }),
      prisma.media.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * limit, take: limit }),
    ]);

    const usage = await usageFor(items.map((i) => i.url));
    return {
      breadcrumb,
      folders: folders.map((f) => ({ id: f.id, name: f.name, mediaCount: f._count.media, folderCount: f._count.children })),
      items: items.map((i) => ({ ...i, usage: usage.get(i.url) || 0 })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  // POST /api/admin/media/upload  (multipart: files[], folderId)
  @Post("upload")
  @UseInterceptors(FilesInterceptor("files", MAX_FILES, {
    limits: { fileSize: MAX_FILE_MB * 1024 * 1024 },
    fileFilter: (_req: unknown, file: { mimetype: string }, cb: (e: Error | null, ok: boolean) => void) =>
      file.mimetype.startsWith("image/") ? cb(null, true) : cb(new BadRequestException("Only image files are allowed"), false),
  }))
  async upload(@Req() req: Request, @UploadedFiles() files: UploadedFile[], @Body("folderId") folderIdRaw?: string) {
    await requireAdmin(req);
    if (!files?.length) throw new BadRequestException("No image selected");
    const folderId = folderIdRaw || null;
    if (folderId && !(await prisma.mediaFolder.findUnique({ where: { id: folderId } }))) {
      throw new NotFoundException("Folder not found");
    }

    const created = [];
    for (const file of files) {
      let asset;
      try {
        asset = await uploadToCloudinary(file.buffer, file.originalname, file.mimetype);
      } catch (error) {
        throw new BadGatewayException(`Upload failed for ${file.originalname}: ${error instanceof Error ? error.message : "Cloudinary error"}`);
      }
      const baseName = slugify(file.originalname.replace(/\.[^.]+$/, "")) || "image";
      const media = await prisma.media.create({
        data: {
          url: asset.secure_url,
          publicId: asset.public_id,
          fileName: `${baseName}-${Date.now()}`,
          format: asset.format ?? null,
          width: asset.width ?? null,
          height: asset.height ?? null,
          bytes: asset.bytes ?? file.size,
          folderId,
        },
      });
      created.push({ ...media, usage: 0 });
    }
    return { items: created };
  }

  // POST /api/admin/media/folders  { name, parentId }
  @Post("folders")
  async createFolder(@Req() req: Request, @Body() body: { name?: string; parentId?: string | null }) {
    await requireAdmin(req);
    const name = (body?.name || "").trim();
    if (!name || name.length > 60) throw new BadRequestException("Folder name is required (max 60 characters)");
    const parentId = body?.parentId || null;
    if (parentId && !(await prisma.mediaFolder.findUnique({ where: { id: parentId } }))) {
      throw new NotFoundException("Parent folder not found");
    }
    const duplicate = await prisma.mediaFolder.findFirst({ where: { parentId, name: { equals: name, mode: "insensitive" } } });
    if (duplicate) throw new ConflictException("A folder with this name already exists here");
    return prisma.mediaFolder.create({ data: { name, parentId } });
  }

  // DELETE /api/admin/media/folders/:id  (only empty folders)
  @Delete("folders/:id")
  async deleteFolder(@Req() req: Request, @Param("id") id: string) {
    await requireAdmin(req);
    const folder = await prisma.mediaFolder.findUnique({ where: { id }, include: { _count: { select: { media: true, children: true } } } });
    if (!folder) throw new NotFoundException("Folder not found");
    if (folder._count.media || folder._count.children) throw new ConflictException("Folder is not empty");
    await prisma.mediaFolder.delete({ where: { id } });
    return { ok: true };
  }

  // DELETE /api/admin/media/:id  (refuses while the image is in use)
  @Delete(":id")
  async remove(@Req() req: Request, @Param("id") id: string) {
    await requireAdmin(req);
    const media = await prisma.media.findUnique({ where: { id } });
    if (!media) throw new NotFoundException("Image not found");
    const used = (await usageFor([media.url])).get(media.url) || 0;
    if (used > 0) throw new ConflictException(`This image is used in ${used} place(s). Replace it there first.`);
    if (media.publicId) {
      try {
        await deleteFromCloudinary(media.publicId);
      } catch (error) {
        throw new BadGatewayException(error instanceof Error ? error.message : "Cloudinary delete failed");
      }
    }
    await prisma.media.delete({ where: { id } });
    return { ok: true };
  }
}
