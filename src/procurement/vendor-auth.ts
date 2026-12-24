import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";
import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import nodemailer from "nodemailer";
import { prisma } from "../lib/prisma";
import { digest } from "../transport";

const sessionSeconds = 180 * 86400;
const clearCode = { otpHash: null, otpNonce: null, otpExpires: null };

export function emailAddress(input: unknown) {
  if (typeof input !== "string")
    throw new BadRequestException("Enter your registered email.");
  const email = input.trim().toLowerCase();
  if (
    email.length > 254 ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)
  )
    throw new BadRequestException("Invalid email address.");
  return email;
}

export async function changeAccess(id: string, email: string | null) {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.vendor.update({
        where: { id },
        data: {
          bidEmail: email,
          ...clearCode,
          nextMailAt: null,
          otpWindow: null,
          mailCount: 0,
          checkCount: 0,
        },
      });
      await tx.vendorSession.deleteMany({ where: { vendorId: id } });
    });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002")
      throw new ConflictException("Email belongs to another supplier.");
    throw err;
  }
}

function signature(email: string, nonce: string, code: string) {
  const secret = process.env.SUPPLIER_OTP_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32)
    throw new ServiceUnavailableException(
      "Configure supplier email verification.",
    );
  return createHmac("sha256", secret)
    .update(JSON.stringify([email, nonce, code]))
    .digest("hex");
}

export async function sendCode(email: string) {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, "");
  if (!user || !pass)
    throw new ServiceUnavailableException("Configure Gmail delivery.");
  const code = randomInt(1000000).toString().padStart(6, "0");
  const nonce = randomBytes(16).toString("hex");
  const hash = signature(email, nonce, code);
  // A supplier whose profile email matches but who was never given bid access
  // gets it automatically, so the email saved on the vendor is enough to sign in.
  const known = await prisma.vendor.findUnique({ where: { bidEmail: email }, select: { id: true } });
  if (!known) {
    const byProfile = await prisma.vendor.findMany({
      where: { bidEmail: null, email: { equals: email, mode: "insensitive" } },
      select: { id: true },
      take: 2,
    });
    if (byProfile.length === 1) {
      await prisma.vendor.updateMany({ where: { id: byProfile[0].id, bidEmail: null }, data: { bidEmail: email } });
    } else {
      throw new NotFoundException(
        "This email is not registered for supplier access. Ask Medixo to add it to your supplier profile.",
      );
    }
  }
  const id = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Vendor" WHERE "bidEmail"=${email} FOR UPDATE`;
    const vendor = await tx.vendor.findUnique({ where: { bidEmail: email } });
    if (!vendor) return null;
    const now = Date.now();
    const fresh =
      !vendor.otpWindow || vendor.otpWindow.getTime() + 3600000 <= now;
    if (
      (vendor.nextMailAt && vendor.nextMailAt.getTime() > now) ||
      (!fresh && vendor.mailCount >= 5)
    )
      throw new HttpException(
        "Please wait before requesting another code.",
        429,
      );
    await tx.vendor.update({
      where: { id: vendor.id },
      data: {
        otpHash: hash,
        otpNonce: nonce,
        otpExpires: new Date(now + 600000),
        checkCount: 0,
        nextMailAt: new Date(now + 60000),
        mailCount: fresh ? 1 : vendor.mailCount + 1,
        otpWindow: fresh ? new Date(now) : vendor.otpWindow,
      },
    });
    return vendor.id;
  });
  if (id) {
    try {
      const mail = nodemailer.createTransport({
        service: "gmail",
        auth: { user, pass },
        connectionTimeout: 10000,
        socketTimeout: 15000,
      });
      await mail.sendMail({
        from: user,
        to: email,
        subject: "Medixo supplier verification",
        text:
          "Your Medixo code is " +
          code +
          ". It expires in 10 minutes. Do not share this code.",
      });
    } catch (error) {
      // Shows the real Gmail error (e.g. "Invalid login: 535 ...") in the backend terminal
      console.error("[supplier OTP] Gmail send failed:", error instanceof Error ? error.message : error);
      await prisma.vendor.updateMany({
        where: { id, otpNonce: nonce },
        data: clearCode,
      });
      throw new ServiceUnavailableException(
        "Email delivery failed. Try again in a minute.",
      );
    }
  }
  return {
    message:
      "A 6-digit code has been sent to your email. Check your spam folder too.",
  };
}

export async function verifyCode(email: string, code: unknown) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code))
    throw new BadRequestException("Enter the six-digit email code.");
  const token = randomBytes(32).toString("hex");
  const ok = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Vendor" WHERE "bidEmail"=${email} FOR UPDATE`;
    const v = await tx.vendor.findUnique({ where: { bidEmail: email } });
    if (
      !v?.otpHash ||
      !v.otpNonce ||
      !v.otpExpires ||
      v.otpExpires.getTime() <= Date.now() ||
      v.checkCount >= 5
    )
      return false;
    if (
      !timingSafeEqual(
        Buffer.from(v.otpHash, "hex"),
        Buffer.from(signature(email, v.otpNonce, code), "hex"),
      )
    ) {
      await tx.vendor.update({
        where: { id: v.id },
        data: { checkCount: { increment: 1 } },
      });
      return false;
    }
    await tx.vendor.update({ where: { id: v.id }, data: clearCode });
    await tx.vendorSession.deleteMany({
      where: { vendorId: v.id, expiresAt: { lte: new Date() } },
    });
    await tx.vendorSession.create({
      data: {
        vendorId: v.id,
        digest: digest(token),
        expiresAt: new Date(Date.now() + sessionSeconds * 1000),
      },
    });
    return true;
  });
  if (!ok) throw new UnauthorizedException("Invalid or expired code.");
  return { token, maxAge: sessionSeconds };
}

export function sessionKey(req: Request) {
  return digest((req.headers.authorization || "").replace(/^Bearer /, ""));
}
export async function vendorSession(req: Request) {
  const session = await prisma.vendorSession.findUnique({
    where: { digest: sessionKey(req) },
    include: { vendor: { select: { name: true, bidEmail: true } } },
  });
  if (!session?.vendor.bidEmail || session.expiresAt <= new Date())
    throw new UnauthorizedException("Verify your email to continue.");
  return session;
}

/** Best-effort e-mail to a supplier (forecast accepted, …). Never throws: the change is already saved. */
export async function mailVendor(to: string | null | undefined, subject: string, text: string) {
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, "");
  if (!to || !user || !pass) return false;
  try {
    const mail = nodemailer.createTransport({ service: "gmail", auth: { user, pass }, connectionTimeout: 10000, socketTimeout: 15000 });
    await mail.sendMail({ from: user, to, subject, text });
    return true;
  } catch (error) {
    console.error("[supplier mail] send failed:", error instanceof Error ? error.message : error);
    return false;
  }
}
