import { prisma } from "../../lib/prisma";
import bcrypt from "bcryptjs";
import { PHONE_ERROR, normalizeBdPhone, phoneForms } from "../../lib/phone";
import { passwordError } from "../../lib/password";
import { MarketerError, checkMarketer } from "../../lib/marketers";
import { GeoError, cleanPoint, setShopLocation } from "../../lib/geo";

export async function POST(req: Request) {
  try {
    const { name, email, phone: rawPhone, password, address, shopName, role, deliveryCodeId, location, marketerId } = await req.json();

    const pwError = passwordError(password);
    if (pwError) return Response.json({ error: pwError }, { status: 400 });
    if (role !== "SHOP_OWNER") return Response.json({error:"Customer registration only"},{status:400});
    // Basic validation
    if (!name || !email || !rawPhone || !password || !address || !role) {
      return Response.json(
        { error: "Missing required fields" },
        { status: 400 }
      );
    }

    // one form for every number (+880 and 10 digits), so login works however it is typed
    const phone = normalizeBdPhone(rawPhone);
    if (!phone) return Response.json({ error: PHONE_ERROR }, { status: 400 });

    // Check if user already exists
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ email }, { phone: { in: phoneForms(phone) } }],
      },
    });

    if (existingUser) {
      return Response.json(
        { error: "User with this email or phone already exists" },
        { status: 400 }
      );
    }

    if (typeof deliveryCodeId !== "string" || !deliveryCodeId || !await prisma.deliveryCode.findUnique({where:{id:deliveryCodeId},select:{id:true}})) {
      return Response.json({error:"Select a valid delivery code."},{status:400});
    }
    // the shop's pin, taken on the phone at the shop (optional; an admin can set it later)
    let pin: ReturnType<typeof cleanPoint> | null = null;
    if (location != null) {
      try {
        pin = cleanPoint(location);
      } catch (e) {
        if (e instanceof GeoError) return Response.json({ error: e.message }, { status: 400 });
        throw e;
      }
    }
    // who brought the shop in (optional)
    let marketer: string | null = null;
    try {
      marketer = await checkMarketer(marketerId);
    } catch (e) {
      if (e instanceof MarketerError) return Response.json({ error: e.message }, { status: 400 });
      throw e;
    }
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create user (and the pin's first history line)
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
      data: {
        name,
        email,
        phone,
        password: hashedPassword,
        address,
        shopName: shopName || null,
        role: "SHOP_OWNER",
        deliveryCode: { connect: { id: deliveryCodeId } },
      },
      });
      if (marketer) await tx.customerMarketer.create({ data: { userId: created.id, marketerId: marketer } });
      if (pin) await setShopLocation(tx, created.id, pin, "SIGNUP", created.id, "Taken at sign-up");
      return created;
    });

    // Remove password from response
    const { password: _, ...userWithoutPassword } = user;

    return Response.json(
      { message: "User created successfully", user: userWithoutPassword },
      { status: 201 }
    );
  } catch (error) {
    if ((error as {code?:string}).code === "P2025") return Response.json({error:"Delivery code no longer available."},{status:409});
    console.error("Registration error:", error);
    return Response.json(
      { error: "Something went wrong" },
      { status: 500 }
    );
  }
}
