"use server";

import { z } from "zod";
import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { env } from "~/env";
import { db } from "~/server/db";
import {
  requestPasswordReset as requestPasswordResetService,
  resetPassword as resetPasswordService,
  sendLoginCode,
  sendVerificationEmail,
  verifyLoginCode as verifyLoginCodeService,
} from "~/server/services/verification";
import { issueToken } from "~/server/repositories/verificationToken";
import {
  issueTrustedDevice,
  TRUSTED_DEVICE_TTL_MS,
  validateTrustedDevice,
} from "~/server/repositories/trustedDevice";
import { TRUST_COOKIE } from "~/server/auth/config";

const emailSchema = z.string().trim().toLowerCase().email();

const ARCHIVED_MESSAGE =
  "This account is archived. Ask an HR Manager to restore it.";

export type LoginStep =
  | "code_sent"
  | "trusted"
  | "unverified"
  | "invalid"
  | "error";

// authorize() checks all of this again. This only drives the login UI and sends the code.
export async function requestLoginCode(
  email: string,
  password: string,
): Promise<{ step: LoginStep; error?: string }> {
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) return { step: "invalid" };

  const user = await db.user.findUnique({
    where: { email: parsed.data },
    select: {
      id: true,
      email: true,
      password: true,
      emailVerified: true,
      archivedAt: true,
    },
  });
  if (!user?.password || !(await bcrypt.compare(password, user.password))) {
    return { step: "invalid" };
  }
  // After the password check, so it tells a stranger nothing.
  if (user.archivedAt) return { step: "error", error: ARCHIVED_MESSAGE };
  if (!user.emailVerified) return { step: "unverified" };

  const trust = (await cookies()).get(TRUST_COOKIE)?.value;
  if (trust && (await validateTrustedDevice(trust, user.id))) {
    return { step: "trusted" };
  }

  const sent = await sendLoginCode(user.id);
  return sent.ok ? { step: "code_sent" } : { step: "error", error: sent.error };
}

// Re-checks the password on purpose: the code is not the only gate.
export async function verifyLoginCode(
  email: string,
  password: string,
  code: string,
  remember: boolean,
): Promise<{ ok: boolean; error?: string; proof?: string }> {
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) return { ok: false, error: "Invalid email or password" };

  const user = await db.user.findUnique({
    where: { email: parsed.data },
    select: { id: true, password: true, emailVerified: true, archivedAt: true },
  });
  if (!user?.password || !(await bcrypt.compare(password, user.password))) {
    return { ok: false, error: "Invalid email or password" };
  }
  if (user.archivedAt) return { ok: false, error: ARCHIVED_MESSAGE };
  if (!user.emailVerified) {
    return { ok: false, error: "Invalid email or password" };
  }

  // Don't let bad input burn one of the 5 attempts.
  if (!/^\d{6}$/.test(code)) return { ok: false, error: "Incorrect code." };

  const result = await verifyLoginCodeService(user.id, code);
  if (result !== "ok") {
    return {
      ok: false,
      error:
        result === "expired"
          ? "Code expired. Request a new one."
          : result === "locked"
            ? "Too many incorrect attempts. Request a new code."
            : "Incorrect code.",
    };
  }

  const proof = await issueToken("loginproof", user.id);

  if (remember) {
    const raw = await issueTrustedDevice(user.id);
    (await cookies()).set(TRUST_COOKIE, raw, {
      httpOnly: true,
      sameSite: "lax",
      secure: env.NODE_ENV === "production",
      path: "/",
      maxAge: Math.floor(TRUSTED_DEVICE_TTL_MS / 1000),
    });
  }

  return { ok: true, proof };
}

// Same response either way, so nobody can probe for accounts.
export async function resendVerification(email: string): Promise<void> {
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) return;

  const user = await db.user.findUnique({
    where: { email: parsed.data },
    select: { id: true, emailVerified: true, email: true },
  });
  if (!user?.email || user.emailVerified) return;

  try {
    await sendVerificationEmail(user.id);
  } catch {
    // Swallowed on purpose so the response never changes. The user can just retry.
  }
}

export async function requestPasswordReset(email: string): Promise<void> {
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) return;
  try {
    await requestPasswordResetService(parsed.data);
  } catch {
    // Generic on purpose, like resendVerification.
  }
}

export async function resetPasswordWithToken(
  token: string,
  newPassword: string,
): Promise<{ error?: string }> {
  if (!token) return { error: "This reset link is invalid or has expired." };
  const result = await resetPasswordService(token, newPassword);
  return result.ok ? {} : { error: result.error };
}
