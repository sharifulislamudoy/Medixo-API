import { prisma } from "../../../lib/prisma";
import bcrypt from "bcryptjs";
import { PHONE_ERROR, normalizeBdPhone, phoneForms } from "../../../lib/phone";
import { passwordError } from "../../../lib/password";

export async function POST(req: Request) {
  try {
    const { name, email, phone: rawPhone, password, vehicle } = await req.json();

    const pwError = passwordError(password);
    if (pwError) return Response.json({ error: pwError }, { status: 400 });
    // Basic validation
    if (!name || !email || !rawPhone || !password || !vehicle) {
      return Response.json(
        { error: "Missing required fields" },
        { status: 400 }
      );
    }

    // Validate vehicle value
    if (!["BIKE", "CYCLE"].includes(vehicle)) {
      return Response.json(
        { error: "Vehicle must be BIKE or CYCLE" },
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

    // Hash password
    const hashedPassword = await bcrypt.hash(password, 10);

    // Create user with role DELIVERY_BOY and status PENDING
    const user = await prisma.user.create({
      data: {
        name,
        email,
        phone,
        password: hashedPassword,
        address: "", // Delivery boys may not need address at registration
        role: "DELIVERY_BOY",
        status: "PENDING",
        vehicle,
      },
    });

    // Remove password from response
    const { password: _, ...userWithoutPassword } = user;

    return Response.json(
      { message: "Delivery boy account created successfully", user: userWithoutPassword },
      { status: 201 }
    );
  } catch (error) {
    console.error("Delivery boy registration error:", error);
    return Response.json(
      { error: "Something went wrong" },
      { status: 500 }
    );
  }
}
