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
  const record = await prisma.session.findUnique({
    where: { token: digest(value.slice(7)) },
    select: { createdAt: true, user: { select: { id:true, name:true, email:true, phone:true, shopName:true, role:true, status:true, deliveryCodeId:true } } }
  });
  if (!record) {
    // signed in on another device since → say so, so the app can explain why it signed out
    const ended = await prisma.loginEvent.findUnique({ where: { tokenDigest: digest(value.slice(7)) }, select: { endReason: true } });
    throw new UnauthorizedException(ended?.endReason === "OTHER_DEVICE" ? "SIGNED_IN_ELSEWHERE" : undefined);
  }
  if (record.createdAt.getTime() + lifetime <= Date.now() || record.user.status !== "APPROVED")
    throw new UnauthorizedException();
  return record.user;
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
