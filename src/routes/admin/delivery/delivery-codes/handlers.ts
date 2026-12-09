import { prisma } from "../../../../lib/prisma";

export async function publicCodes() {
  return Response.json(await prisma.deliveryCode.findMany({
    select:{id:true,code:true},orderBy:{code:"asc"}
  }));
}
export async function GET() {
  return Response.json(await prisma.deliveryCode.findMany({
    select:{id:true,code:true,users:{where:{role:"DELIVERY_BOY"},select:{id:true,name:true}},_count:{select:{orders:true}}},
    orderBy:{code:"asc"}
  }));
}
export function normalizeCode(raw:unknown){
  if(typeof raw!=="string") return null;
  const code=raw.trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(code)?code:null;
}
export async function POST(req:Request) {
  const code=normalizeCode((await req.json()).code);
  if (!code) return Response.json({error:"Enter a 1–32 character delivery code (letters, numbers, hyphen or underscore)."},{status:400});
  try {
    return Response.json(await prisma.deliveryCode.create({data:{code}}),{status:201});
  } catch(e){
    if ((e as {code?:string}).code==="P2002") return Response.json({error:"Delivery code already exists."},{status:409});
    throw e;
  }
}
