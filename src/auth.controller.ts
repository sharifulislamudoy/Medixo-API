import { BadRequestException, Body, Controller, Get, HttpCode, Post, Req, UnauthorizedException, ConflictException } from "@nestjs/common";
import type { Request } from "express";
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { prisma } from "./lib/prisma";
import { authenticate, digest, lifetime } from "./transport";
import { clientOf, endLogins } from "./lib/login-events";
import { digitsOf, phoneForms } from "./lib/phone";
@Controller("auth")
export class AuthController {
  @Post("login") @HttpCode(200)
  async login(@Body() body: Record<string,unknown>, @Req() req: Request) {
    const {phone,password,role} = body;
    if (typeof phone !== "string" || typeof password !== "string" || !["ADMIN","SHOP_OWNER","DELIVERY_BOY"].includes(String(role))) throw new BadRequestException();
    const client = clientOf(req, body.deviceId);
    // "+880 1711-234567", "8801711234567" and "01711 234567" are all the same number. Two old accounts can
    // still hold it in different forms: the one with this role and password signs in.
    let accounts = await prisma.user.findMany({where:{phone:{in:[...new Set([...phoneForms(phone),phone.trim()])]}}});
    // an old account whose saved number is not 10 digits: compare digits only, without 880 and 0 in front
    // (the sign-in page may have dropped them)
    const digits = digitsOf(phone).replace(/^(00)?(880)?0*/, "");
    if (!accounts.length && digits) {
      const odd = await prisma.$queryRaw<{id:string}[]>`SELECT id FROM "User" WHERE regexp_replace(regexp_replace(phone, '[^0-9]', '', 'g'), '^(00)?(880)?0*', '') = ${digits} LIMIT 5`;
      if (odd.length) accounts = await prisma.user.findMany({where:{id:{in:odd.map(o => o.id)}}});
    }
    let user = accounts.find(a => a.role === role) ?? accounts[0];
    let matched = false;
    for (const a of accounts) {
      if (a.role !== role || !(await bcrypt.compare(password,a.password))) continue;
      user = a; matched = true;
      break;
    }
    const failed = async (failReason: string) =>
      prisma.loginEvent.create({data:{userId:user?.id ?? null,phone:phone.slice(0,30),role:String(role),success:false,failReason,...client}}).catch(() => {});
    if (!user || !matched) {
      await failed("WRONG_PASSWORD");
      throw new UnauthorizedException("Incorrect phone or password for this portal");
    }
    if (user.status !== "APPROVED") {
      await failed("NOT_APPROVED");
      throw new UnauthorizedException("Your account needs admin approval");
    }
    const token = randomBytes(32).toString("hex");
    await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
      await tx.session.deleteMany({where:{userId:user.id,createdAt:{lt:new Date(Date.now()-lifetime)}}});
      // One device per account (admins excepted): signing in here signs the other device out.
      if (role !== "ADMIN") {
        const old = await tx.session.findMany({where:{userId:user.id},select:{token:true}});
        await endLogins(tx, old.map(o => o.token), "OTHER_DEVICE");
        await tx.session.deleteMany({where:{userId:user.id}});
      }
      await tx.session.create({data:{userId:user.id,token:digest(token),ipAddress:client.ip,userAgent:client.userAgent}});
      await tx.loginEvent.create({data:{userId:user.id,phone:user.phone,role:user.role,success:true,tokenDigest:digest(token),...client}});
    });
    return {token};
  }
  @Get("me") async me(@Req() req: Request) { return {user:await authenticate(req)}; }
  @Post("logout") @HttpCode(200)
  async logout(@Req() req: Request) {
    const t = digest(req.headers.authorization?.slice(7) ?? "");
    await prisma.$transaction(async tx => {
      await endLogins(tx, [t], "LOGOUT");
      await tx.session.deleteMany({where:{token:t}});
    });
    return {ok:true};
  }
}
