import { prisma } from "../../../../../lib/prisma";
import {normalizeCode} from "../handlers";
type Context={params:Promise<{id:string}>};
export async function PUT(req:Request,{params}:Context) {
  const {id}=await params;
  const code=normalizeCode((await req.json()).code);
  if(!code) return Response.json({error:"Invalid delivery code."},{status:400});
  try {
    return Response.json(await prisma.deliveryCode.update({where:{id},data:{code}}));
  } catch(e){
    const reason=(e as {code?:string}).code;
    if(reason==="P2002" || reason==="P2025") return Response.json({error:"Code already exists or was removed."},{status:409});
    throw e;
  }
}
export async function DELETE(_:Request,{params}:Context) {
  const {id}=await params;
  return prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "DeliveryCode" WHERE id=${id} FOR UPDATE`;
    const result=await tx.deliveryCode.deleteMany({where:{id,users:{none:{}},orders:{none:{}}}});
    return result.count?Response.json({ok:true}):Response.json({error:"Only unused delivery codes can be deleted."},{status:409});
  });
}
