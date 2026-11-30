import "server-only";
import bcrypt from "bcryptjs";
import { env } from "~/env";
import { db } from "~/server/db";
import { passwordSchema } from "~/schemas/auth";
import { recordAudit } from "~/server/repositories/audit";
import {
  consumeToken,
  issueToken,
  issueCode,
  peekToken,
  verifyCode,
  TokenRateLimitError,
  type CodeResult,
} from "~/server/repositories/verificationToken";
import { revokeAllForUser } from "~/server/repositories/trustedDevice";
import { sendMail } from "~/server/mail/mailer";
import {
  loginCodeTemplate,
  resetPasswordTemplate,
  stepUpCodeTemplate,
  verifyEmailTemplate,
  welcomeTemplate,
} from "~/server/mail/templates";

const BCRYPT_ROUNDS = 12;

function linkFor(path: string, rawToken: string): string {
  return `${env.APP_URL}${path}?token=${encodeURIComponent(rawToken)}`;
}

// Throws if the email fails to send, the caller decides whether that's fatal.
export async function sendVerificationEmail(
  userId: string,
  tempPassword?: string,
): Promise<void> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true, emailVerified: true },
  });
  if (!user?.email || user.emailVerified) return;

  const raw = await issueToken("verify", userId);
  const url = linkFor("/verify-email", raw);
  const email = tempPassword
    ? welcomeTemplate({ name: user.name, url, tempPassword })
    : verifyEmailTemplate({ name: user.name, url });
  await sendMail({ to: user.email, ...email });
}

export async function confirmEmail(
  rawToken: string,
): Promise<{ ok: boolean; alreadyVerified: boolean }> {
  const bound = await consumeToken(rawToken);
  if (!bound || bound.purpose !== "verify") {
    return { ok: false, alreadyVerified: false };
  }

  const user = await db.user.findUnique({
    where: { id: bound.userId },
    select: { name: true, emailVerified: true },
  });
  if (!user) return { ok: false, alreadyVerified: false };
  if (user.emailVerified) return { ok: true, alreadyVerified: true };

  await db.user.update({
    where: { id: bound.userId },
    data: { emailVerified: new Date() },
  });
  await recordAudit({
    actorId: bound.userId,
    actorName: user.name ?? "(unknown)",
    action: "user.email_verified",
    targetType: "user",
    targetId: bound.userId,
    targetName: user.name,
  });
  return { ok: true, alreadyVerified: false };
}

// Same response whether or not the account exists, which is why the rate limit is swallowed too.
export async function requestPasswordReset(email: string): Promise<void> {
  const user = await db.user.findUnique({
    where: { email },
    select: { id: true, name: true, email: true, password: true },
  });
  if (!user?.email || !user.password) return;

  try {
    const raw = await issueToken("reset", user.id);
    const mail = resetPasswordTemplate({
      name: user.name,
      url: linkFor("/reset-password", raw),
    });
    await sendMail({ to: user.email, ...mail });
  } catch (error) {
    if (error instanceof TokenRateLimitError) return;
    throw error;
  }
}

export async function isResetLinkUsable(rawToken: string): Promise<boolean> {
  return (await peekToken(rawToken))?.purpose === "reset";
}

export async function resetPassword(
  rawToken: string,
  newPassword: string,
): Promise<{ ok: boolean; error?: string }> {
  const parsed = passwordSchema.safeParse(newPassword);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message };
  }

  const bound = await consumeToken(rawToken);
  if (!bound || bound.purpose !== "reset") {
    return { ok: false, error: "This reset link is invalid or has expired." };
  }

  const user = await db.user.findUnique({
    where: { id: bound.userId },
    select: { name: true },
  });
  if (!user) {
    return { ok: false, error: "This reset link is invalid or has expired." };
  }

  const hashed = await bcrypt.hash(parsed.data, BCRYPT_ROUNDS);
  await db.user.update({
    where: { id: bound.userId },
    data: { password: hashed, mustChangePassword: false },
  });
  // Drop remembered devices so whoever triggered the reset loses the 2FA skip.
  await revokeAllForUser(bound.userId);
  await recordAudit({
    actorId: bound.userId,
    actorName: user.name ?? "(unknown)",
    action: "user.password_reset",
    targetType: "user",
    targetId: bound.userId,
    targetName: user.name,
  });
  return { ok: true };
}

export async function sendPasswordChangeCode(
  userId: string,
): Promise<{ ok: boolean; error?: string }> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true },
  });
  if (!user?.email) {
    return { ok: false, error: "No email address on file for this account." };
  }

  try {
    const code = await issueCode("pwchange", userId);
    const mail = stepUpCodeTemplate({ name: user.name, code });
    await sendMail({ to: user.email, ...mail });
    return { ok: true };
  } catch (error) {
    if (error instanceof TokenRateLimitError) {
      return {
        ok: false,
        error: "Please wait a minute before requesting another code.",
      };
    }
    throw error;
  }
}

export async function verifyPasswordChangeCode(
  userId: string,
  code: string,
): Promise<CodeResult> {
  return verifyCode("pwchange", userId, code);
}

export async function sendLoginCode(
  userId: string,
): Promise<{ ok: boolean; error?: string }> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true },
  });
  if (!user?.email) {
    return { ok: false, error: "No email address on file for this account." };
  }

  try {
    const code = await issueCode("login", userId);
    const mail = loginCodeTemplate({ name: user.name, code });
    await sendMail({ to: user.email, ...mail });
    return { ok: true };
  } catch (error) {
    if (error instanceof TokenRateLimitError) {
      return {
        ok: false,
        error: "Please wait a minute before requesting another code.",
      };
    }
    throw error;
  }
}

export async function verifyLoginCode(
  userId: string,
  code: string,
): Promise<CodeResult> {
  return verifyCode("login", userId, code);
}
