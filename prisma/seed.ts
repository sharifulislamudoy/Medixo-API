import "dotenv/config";
import { PrismaClient, Role, UserStatus } from "@prisma/client";
import bcrypt from "bcryptjs";
import { PHONE_ERROR, normalizeBdPhone } from "../src/lib/phone";

const prisma = new PrismaClient();   // 🔥 NO OPTIONS HERE

async function main() {
  const { ADMIN_EMAIL: email, ADMIN_PHONE: typedPhone, ADMIN_PASSWORD: password } = process.env;
  if (!email || !typedPhone || !password || password.length < 12) throw new Error("Set ADMIN_EMAIL, ADMIN_PHONE and a 12+ character ADMIN_PASSWORD");
  const phone = normalizeBdPhone(typedPhone);
  if (!phone) throw new Error(`ADMIN_PHONE: ${PHONE_ERROR}`);
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && (existing.role !== "ADMIN" || normalizeBdPhone(existing.phone) !== phone)) throw new Error("Admin identity conflict");
  const hashedPassword = await bcrypt.hash(password, 12);

  await prisma.user.upsert({
    where: { email: email },
    update: {},
    create: {
      name: "Super Admin",
      email: email,
      phone: phone,
      password: hashedPassword,
      address: "Head Office",
      role: Role.ADMIN,
      status: UserStatus.APPROVED,
      shopName: "Medixo"
    },
  });

  console.log("✅ Admin created successfully");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
