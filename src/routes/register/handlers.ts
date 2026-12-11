import { prisma } from "../../lib/prisma";
import bcrypt from "bcryptjs";
import { passwordError } from "../../lib/password";

export async function POST(req: Request) {
  try {
    const { name, email, phone, password, address, shopName, role, deliveryCodeId } = await req.json();

    const pwError = passwordError(password);
    if (pwError) return Response.json({ error: pwError }, { status: 400 });
    if (role !== "SHOP_OWNER") return Response.json({error:"Customer registration only"},{status:400});
    // Basic validation
    if (!name || !email || !phone || !password || !address || !role) {
      return Response.json(
        { error: "Missing required fields" },
        { status: 400 }
      );
    }

    // Check if user already exists
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ email }, { phone }],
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
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create user
    const user = await prisma.user.create({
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
