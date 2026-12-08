import { BadRequestException, Body, Controller, Get, HttpCode, Post, Req, UnauthorizedException, ConflictException } from "@nestjs/common";
import type { Request } from "express";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { prisma } from "./lib/prisma";
import { authenticate, digest, lifetime } from "./transport";
@Controller("auth")
export class AuthController {
  @Post("login") @HttpCode(200)
  async login(@Body() body: Record<string,unknown>) {
    const {phone,password,role} = body;
    if (typeof phone !== "string" || typeof password !== "string" || !["ADMIN","SHOP_OWNER","DELIVERY_BOY"].includes(String(role))) throw new BadRequestException();
    const user = await prisma.user.findUnique({where:{phone}});
    if (!user || user.role !== role || !(await bcrypt.compare(password,user.password))) throw new UnauthorizedException("Incorrect phone or password for this portal");
    if (user.status !== "APPROVED") throw new UnauthorizedException("Your account needs admin approval");
    const token = randomBytes(32).toString("hex");
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
      await tx.session.deleteMany({where:{userId:user.id,createdAt:{lt:new Date(Date.now()-lifetime)}}});
      // Replace the previous customer or courier session when signing in on another device.
      if (role !== "ADMIN") await tx.session.deleteMany({where:{userId:user.id}});
      await tx.session.create({data:{userId:user.id,token:digest(token)}});
    });
    return {token};
  }
  @Get("me") async me(@Req() req: Request) { return {user:await authenticate(req)}; }
  @Post("logout") @HttpCode(200)
  async logout(@Req() req: Request) {
    await prisma.session.deleteMany({where:{token:digest(req.headers.authorization?.slice(7) ?? "")}});
    return {ok:true};
  }
}
