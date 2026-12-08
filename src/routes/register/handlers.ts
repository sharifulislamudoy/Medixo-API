import { prisma } from "../../lib/prisma";
import bcrypt from "bcryptjs";

export async function POST(req: Request) {
  try {
    const { name, email, phone, password, address, shopName, role, areaId } = await req.json();

    if (typeof password !== "string" || password.length < 8 || password.length > 72) return Response.json({error:"Password must be 8–72 characters"},{status:400});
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

    // Hash password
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
        // If areaId is provided, connect to that area
        ...(areaId && { area: { connect: { id: areaId } } }),
      },
    });

    // Remove password from response
    const { password: _, ...userWithoutPassword } = user;

    return Response.json(
      { message: "User created successfully", user: userWithoutPassword },
      { status: 201 }
    );
  } catch (error) {
    console.error("Registration error:", error);
    return Response.json(
      { error: "Something went wrong" },
      { status: 500 }
    );
  }
}
