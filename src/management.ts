import {isRateChecker} from "./lib/analyzeUser";
import { endpoint } from "./transport";
import { prisma } from "./lib/prisma";
import { UserStatus } from "@prisma/client";
import bcrypt from "bcryptjs";
import { passwordError } from "./lib/password";
import { vendorData, VendorInputError, vendorProfileSelect } from "./lib/vendor-profile";
const invalid = (error:string) => Response.json({error},{status:400});
async function updateAccount(id:string, status?:UserStatus, deliveryCodeId?:string|null) {
  if (!id || (status !== undefined && !Object.values(UserStatus).includes(status))) return invalid("Invalid account or status");
  if (status===undefined && deliveryCodeId===undefined) return invalid("Select a delivery code");
  return prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${id} FOR UPDATE`;
    const user=await tx.user.findUnique({where:{id},select:{role:true,deliveryCodeId:true}});
    if(!user || user.role==="ADMIN") return invalid("Account cannot be updated");
    if(deliveryCodeId!==undefined && deliveryCodeId!==null){
      if(typeof deliveryCodeId!=="string" || !deliveryCodeId) return invalid("Invalid delivery code");
      const codes=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "DeliveryCode" WHERE id=${deliveryCodeId} FOR UPDATE`;
      if(!codes.length) return invalid("Delivery code not found");
      if(user.role==="DELIVERY_BOY" && await tx.user.findFirst({where:{role:"DELIVERY_BOY",deliveryCodeId,id:{not:id}},select:{id:true}}))
        return Response.json({error:"This code is assigned to another delivery partner."},{status:409});
    }
    const assigned=deliveryCodeId===undefined?user.deliveryCodeId:deliveryCodeId;
    if(!assigned && (status==="APPROVED" || user.role==="SHOP_OWNER" && deliveryCodeId===null))
      return invalid("Assign a delivery code first.");
    // What a delivery man already finished stays his (earnings, history) when his code changes: orders
    // finished before OrderRider existed are his only through the code, so write his name on them first.
    if(user.role==="DELIVERY_BOY" && user.deliveryCodeId && deliveryCodeId!==undefined && deliveryCodeId!==user.deliveryCodeId)
      await tx.$executeRaw`
        INSERT INTO "OrderRider" ("orderId","riderId","updatedAt")
        SELECT id, ${id}, NOW() FROM "Order"
        WHERE "deliveryCodeId"=${user.deliveryCodeId} AND status IN ('DELIVERED','RETURNED')
        ON CONFLICT ("orderId") DO NOTHING`;
    await tx.user.update({where:{id},data:{status,deliveryCodeId}});
    // Open orders follow the customer's current code (shipped orders stay with their delivery partner).
    if(user.role==="SHOP_OWNER" && deliveryCodeId)
      await tx.order.updateMany({where:{userId:id,status:{in:["PENDING","PROCESSING"]}},data:{deliveryCodeId}});
    return Response.json({ok:true});
  });
}
export const extraControllers = [
  endpoint("POST","admin/activity/assessment","ADMIN",async req=>{
    const {totalOrders,totalPageViews,topPages}=await req.json();
    if (!Number.isSafeInteger(totalOrders) || !Number.isSafeInteger(totalPageViews) || !Array.isArray(topPages)) return invalid("Invalid activity summary");
    return Response.json(await isRateChecker({totalOrders,totalPageViews,topPages}));
  }),
  endpoint("POST","admin/users/update-status","ADMIN",async req=>{
    const b=await req.json(); return updateAccount(b.userId,b.newStatus,b.deliveryCodeId);
  }),
  endpoint("PATCH","admin/users/:id/status","ADMIN",async (req,{params})=>{
    const b=await req.json(); return updateAccount((await params).id,b.status,b.deliveryCodeId);
  }),
  endpoint("PUT","admin/users/:id/delivery-code","ADMIN",async (req,{params})=>{
    const {deliveryCodeId}=await req.json();
    if (deliveryCodeId !== null && typeof deliveryCodeId !== "string") return invalid("Select a delivery code");
    return updateAccount((await params).id,undefined,deliveryCodeId);
  }),
  // Admin sets a new password for a customer or delivery partner.
  // All of that user's sessions are deleted, so they are signed out everywhere and must use the new password.
  endpoint("PATCH","admin/users/:id/password","ADMIN",async (req,{params})=>{
    const id=(await params).id;
    const {password}=await req.json();
    const error=passwordError(password);
    if(error) return invalid(error);
    const user=await prisma.user.findUnique({where:{id},select:{role:true}});
    if(!user) return Response.json({error:"User not found"},{status:404});
    if(user.role==="ADMIN") return invalid("Admin passwords cannot be changed here");
    const hashed=await bcrypt.hash(password,10);
    const old=await prisma.session.findMany({where:{userId:id},select:{token:true}});
    const [, , sessions]=await prisma.$transaction([
      prisma.user.update({where:{id},data:{password:hashed}}),
      prisma.loginEvent.updateMany({where:{tokenDigest:{in:old.map(o=>o.token)},endedAt:null},data:{endedAt:new Date(),endReason:"PASSWORD_CHANGED"}}),
      prisma.session.deleteMany({where:{userId:id}}),
    ]);
    return Response.json({ok:true,signedOutSessions:sessions.count});
  }),
  endpoint("POST","admin/vendors","ADMIN",async req=>{
    // contact + bank / mobile-banking details (checked in lib/vendor-profile.ts)
    let data;
    try { data=vendorData(await req.json()); }
    catch(e){ if(e instanceof VendorInputError) return Response.json({error:e.message,message:e.message},{status:400}); throw e; }
    return Response.json(await prisma.vendor.create({data:data as {name:string},select:vendorProfileSelect}),{status:201});
  })
];
