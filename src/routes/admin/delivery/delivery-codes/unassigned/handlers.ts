import {prisma} from "../../../../../lib/prisma";
export async function GET() {
  return Response.json(await prisma.deliveryCode.findMany({
    where:{users:{none:{role:"DELIVERY_BOY"}}},select:{id:true,code:true},orderBy:{code:"asc"}
  }));
}
