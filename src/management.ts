import {isRateChecker} from "./lib/analyzeUser";
import { endpoint } from "./transport";
import { prisma } from "./lib/prisma";
import { UserStatus } from "@prisma/client";
const invalid = (error:string) => Response.json({error},{status:400});
async function updateStatus(id:string, status:UserStatus, deliveryCodeId?:string) {
  if (!id || !Object.values(UserStatus).includes(status)) return invalid("Invalid account or status");
  const result = await prisma.user.updateMany({
    where:{id,role:{not:"ADMIN"},...(deliveryCodeId && {role:"DELIVERY_BOY" as const})},
    data:{status,...(deliveryCodeId && {deliveryCodeId})}
  });
  return result.count ? Response.json({ok:true}) : invalid("Account cannot be updated");
}
export const extraControllers = [
  endpoint("POST","admin/activity/assessment","ADMIN",async req=>{
    const {totalOrders,totalPageViews,topPages}=await req.json();
    if (!Number.isSafeInteger(totalOrders) || !Number.isSafeInteger(totalPageViews) || !Array.isArray(topPages)) return invalid("Invalid activity summary");
    return Response.json(await isRateChecker({totalOrders,totalPageViews,topPages}));
  }),
  endpoint("POST","admin/users/update-status","ADMIN",async req=>{
    const b=await req.json(); return updateStatus(b.userId,b.newStatus,b.deliveryCodeId);
  }),
  endpoint("PATCH","admin/users/:id/status","ADMIN",async (req,{params})=>{
    const b=await req.json(); return updateStatus((await params).id,b.status,b.deliveryCodeId);
  }),
  endpoint("PUT","admin/users/:id/delivery-code","ADMIN",async (req,{params})=>{
    const {deliveryCodeId}=await req.json();
    if (deliveryCodeId !== null && typeof deliveryCodeId !== "string") return invalid("Select a delivery code");
    const result=await prisma.user.updateMany({where:{id:(await params).id,role:"DELIVERY_BOY"},data:{deliveryCodeId}});
    return result.count ? Response.json({ok:true}) : invalid("Delivery account not found");
  }),
  endpoint("POST","admin/vendors","ADMIN",async req=>{
    const {name,shopName,email,phone}=await req.json();
    if(typeof name !== "string" || !name.trim()) return invalid("Vendor name is required");
    return Response.json(await prisma.vendor.create({data:{name:name.trim(),shopName,email,phone}}),{status:201});
  })
];
