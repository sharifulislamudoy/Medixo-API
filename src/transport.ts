import { Controller, RequestMapping, RequestMethod, Req, Res, ForbiddenException, UnauthorizedException } from "@nestjs/common";
import type { Request as Incoming, Response as Outgoing } from "express";
import { createHash } from "node:crypto";
import { prisma } from "./lib/prisma";
import { Actor, currentUser } from "./lib/context";

type Access = Actor["role"] | "PUBLIC" | "ALL";
export function digest(token: string) { return createHash("sha256").update(token).digest("hex"); }
export const lifetime = 7 * 24 * 60 * 60 * 1000;
export async function authenticate(req: Incoming) {
  const value = req.headers.authorization;
  if (!value?.startsWith("Bearer ")) throw new UnauthorizedException();
  // One query with a join: this runs before every request (Prisma's nested select would send two)
  const [record] = await prisma.$queryRaw<({ sessionCreatedAt: Date; phone: string; shopName: string | null; status: string } & Actor)[]>`
    SELECT s."createdAt" AS "sessionCreatedAt", u.id, u.name, u.email, u.phone, u."shopName", u.role::text AS role, u.status::text AS status, u."deliveryCodeId"
    FROM "Session" s JOIN "User" u ON u.id = s."userId"
    WHERE s.token = ${digest(value.slice(7))}`;
  if (!record) {
    // signed in on another device since → say so, so the app can explain why it signed out
    const ended = await prisma.loginEvent.findUnique({ where: { tokenDigest: digest(value.slice(7)) }, select: { endReason: true } });
    throw new UnauthorizedException(ended?.endReason === "OTHER_DEVICE" ? "SIGNED_IN_ELSEWHERE" : undefined);
  }
  const { sessionCreatedAt, ...user } = record;
  if (sessionCreatedAt.getTime() + lifetime <= Date.now() || user.status !== "APPROVED")
    throw new UnauthorizedException();
  return user;
}
// Register the existing HTTP contracts as Nest controllers. Access is enforced before every handler.
type Handler = (request: Request, context: {params: Promise<any>}) => Promise<Response>;
export function endpoint(method: keyof typeof RequestMethod, path: string, access: Access, handler: Handler) {
  @Controller(path)
  class ResourceController {
    @RequestMapping({method:RequestMethod[method]})
    async handle(@Req() req: Incoming, @Res() res: Outgoing) {
      const actor = access === "PUBLIC" ? null : await authenticate(req);
      if (actor && access !== "ALL" && actor.role !== access) throw new ForbiddenException();
      const request = new Request("http://backend"+req.originalUrl, {
        method, headers: {"content-type":"application/json"},
        body: ["GET","HEAD"].includes(method) ? undefined : JSON.stringify(req.body ?? {})
      });
      const result = await currentUser.run(actor, () => handler(request, {params:Promise.resolve(req.params)}));
      res.status(result.status);
      result.headers.forEach((value,key) => res.setHeader(key,value));
      res.send(Buffer.from(await result.arrayBuffer()));
    }
  }
  Object.defineProperty(ResourceController, "name", {value: method+" "+path});
  return ResourceController;
}
