"use server";

import { randomInt } from "crypto";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { auth } from "~/server/auth";
import { db } from "~/server/db";
import { getManagerOrError } from "~/server/auth/guards";
import { getActorName, recordAudit } from "~/server/repositories/audit";
import { revokeAllForUser } from "~/server/repositories/trustedDevice";
import {
  archiveUserRecord,
  createUserIfDirectorFree,
  getEmailStatus,
  getUserAdminView,
  restoreUserRecord,
} from "~/server/repositories/user";
import {
  sendVerificationEmail,
  sendPasswordChangeCode,
  verifyPasswordChangeCode,
} from "~/server/services/verification";
import { type Role } from "~/types/roles";
import { passwordSchema, userNameSchema } from "~/schemas/auth";
import { DEMO_EMAIL_MESSAGE, DEMO_EMAIL_PATTERN } from "~/lib/demoEmail";

const MIN_PASSWORD = 8;
const MAX_PASSWORD = 72; // bcrypt ignores anything past 72 bytes

function passwordError(pw: string): string | null {
  if (pw.length < MIN_PASSWORD)
    return `Password must be at least ${MIN_PASSWORD} characters`;
  if (pw.length > MAX_PASSWORD)
    return `Password must be ${MAX_PASSWORD} characters or fewer`;
  return null;
}

const ONE_DIRECTOR_ERROR =
  "There is already an HR Director. Archive them first.";

const createUserSchema = z.object({
  name: userNameSchema,
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email("Invalid email")
    .max(254)
    .regex(DEMO_EMAIL_PATTERN, DEMO_EMAIL_MESSAGE),
  // Checked at runtime: the TS type is gone over the wire, so a caller could send MANAGER.
  role: z.enum(["STAFF", "DIRECTOR"]),
});

// No look-alike characters, so it's easy to type from the email.
const TEMP_PASSWORD_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
const TEMP_PASSWORD_LENGTH = 12;

function generateTempPassword(): string {
  return Array.from({ length: TEMP_PASSWORD_LENGTH }, () =>
    TEMP_PASSWORD_ALPHABET.charAt(randomInt(TEMP_PASSWORD_ALPHABET.length)),
  ).join("");
}

export type UserRow = {
  id: string;
  name: string | null;
  email: string | null;
  role: Role;
  createdAt: Date | null;
  sessionsHandled: number;
  archived: boolean;
};

export async function getUsers(): Promise<UserRow[]> {
  const session = await auth();
  const role = session?.user?.role;
  if (role !== "MANAGER" && role !== "DIRECTOR") return [];
  const rows = await db.user.findMany({
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      createdAt: true,
      archivedAt: true,
      _count: { select: { analysisSessions: true } },
    },
    orderBy: { name: "asc" },
  });
  return rows.map(({ _count, archivedAt, ...r }) => ({
    ...r,
    role: r.role as Role,
    sessionsHandled: _count.analysisSessions,
    archived: archivedAt !== null,
  }));
}

export async function createUser(data: {
  name: string;
  email: string;
  role: "STAFF" | "DIRECTOR";
}): Promise<{ error?: string; warning?: string }> {
  const guard = await getManagerOrError();
  if (!guard.ok) return { error: guard.error };

  const parsed = createUserSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  const { name, email, role } = parsed.data;

  const emailStatus = await getEmailStatus(email);
  if (emailStatus === "archived") {
    return {
      error:
        "This email belongs to an archived account. Use 'Show archived accounts' at the bottom of the list to restore it.",
    };
  }
  if (emailStatus === "taken") return { error: "Email already in use" };

  const tempPassword = generateTempPassword();
  const created = await createUserIfDirectorFree({
    name,
    email,
    role,
    passwordHash: await bcrypt.hash(tempPassword, 12),
  });
  if (created === "director_taken") return { error: ONE_DIRECTOR_ERROR };

  await recordAudit({
    actorId: guard.user.id,
    actorName: await getActorName(guard.user.id),
    action: "user.create",
    targetType: "user",
    targetId: created.id,
    targetName: email,
  });

  // A mail failure shouldn't undo the account. The user can recover with Forgot password.
  try {
    await sendVerificationEmail(created.id, tempPassword);
  } catch (err) {
    console.warn("createUser: welcome email failed", err);
    return {
      warning:
        "Account created, but the email with the temporary password failed to send. Ask the user to use 'Forgot password' on the sign-in page.",
    };
  }
  return {};
}

// Sign-in already passed the emailed code, so no second code here.
export async function setOwnPassword(
  newPassword: string,
): Promise<{ error?: string }> {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return { error: "Unauthorized" };

  const parsed = passwordSchema.safeParse(newPassword);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid password" };
  }
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { name: true, password: true, mustChangePassword: true },
  });
  if (!user) return { error: "Unauthorized" };
  if (!user.mustChangePassword)
    return { error: "Your password is already set" };
  if (await bcrypt.compare(parsed.data, user.password)) {
    return { error: "Choose a password different from the temporary one" };
  }

  await db.user.update({
    where: { id: userId },
    data: {
      password: await bcrypt.hash(parsed.data, 12),
      mustChangePassword: false,
    },
  });
  await revokeAllForUser(userId);
  await recordAudit({
    actorId: userId,
    actorName: await getActorName(userId),
    action: "user.password_changed",
    targetType: "user",
    targetId: userId,
    targetName: user.name,
  });
  return {};
}

type ActionResult = { error?: string };

export async function archiveUser(userId: string): Promise<ActionResult> {
  const guard = await getManagerOrError();
  if (!guard.ok) return { error: guard.error };
  if (guard.user.id === userId)
    return { error: "You cannot archive your own account" };

  const target = await getUserAdminView(userId);
  if (!target) return { error: "User not found" };
  if (target.archived) return { error: "Account is already archived" };
  // Hiding the menu item isn't enough, actions are public.
  if (target.role === "MANAGER") {
    return { error: "HR Manager accounts cannot be archived here" };
  }

  await archiveUserRecord(userId);
  // So a remembered device can't skip the code after a restore.
  await revokeAllForUser(userId);
  await recordAudit({
    actorId: guard.user.id,
    actorName: await getActorName(guard.user.id),
    action: "user.archive",
    targetType: "user",
    targetId: userId,
    targetName: target.name,
  });
  return {};
}

export async function restoreUser(userId: string): Promise<ActionResult> {
  const guard = await getManagerOrError();
  if (!guard.ok) return { error: guard.error };

  const target = await getUserAdminView(userId);
  if (!target) return { error: "User not found" };
  if (!target.archived) return { error: "Account is not archived" };
  if ((await restoreUserRecord(userId)) === "director_taken") {
    return { error: ONE_DIRECTOR_ERROR };
  }
  await recordAudit({
    actorId: guard.user.id,
    actorName: await getActorName(guard.user.id),
    action: "user.restore",
    targetType: "user",
    targetId: userId,
    targetName: target.name,
  });
  return {};
}

export async function requestPasswordChangeCode(
  currentPassword: string,
  newPassword: string,
): Promise<{ error?: string }> {
  const session = await auth();
  if (!session?.user?.id) return { error: "Unauthorized" };

  const user = await db.user.findUnique({ where: { id: session.user.id } });
  if (!user?.password) return { error: "Account does not use password login" };

  const isValid = await bcrypt.compare(currentPassword, user.password);
  if (!isValid) return { error: "Current password is incorrect" };
  // Check before sending the code so a rejected password doesn't cost one.
  const parsedNew = passwordSchema.safeParse(newPassword);
  if (!parsedNew.success)
    return { error: parsedNew.error.issues[0]?.message ?? "Invalid password" };
  if (newPassword === currentPassword)
    return { error: "New password must differ from current" };

  const result = await sendPasswordChangeCode(session.user.id);
  return result.ok ? {} : { error: result.error };
}

// Re-checks the current password on purpose: the code is not the only gate.
export async function updateCurrentUserPassword(
  currentPassword: string,
  newPassword: string,
  code: string,
): Promise<{ error?: string }> {
  const session = await auth();
  if (!session?.user?.id) return { error: "Unauthorized" };
  const pwErr = passwordError(newPassword);
  if (pwErr) return { error: pwErr };
  if (newPassword === currentPassword)
    return { error: "New password must differ from current" };

  const user = await db.user.findUnique({ where: { id: session.user.id } });
  if (!user?.password) return { error: "Account does not use password login" };

  const isValid = await bcrypt.compare(currentPassword, user.password);
  if (!isValid) return { error: "Current password is incorrect" };

  // Don't let bad input burn one of the 5 attempts.
  if (!/^\d{6}$/.test(code)) return { error: "Incorrect code." };

  const codeResult = await verifyPasswordChangeCode(session.user.id, code);
  if (codeResult !== "ok") {
    return {
      error:
        codeResult === "expired"
          ? "Code expired. Request a new one."
          : codeResult === "locked"
            ? "Too many incorrect attempts. Request a new code."
            : "Incorrect code.",
    };
  }

  const hashed = await bcrypt.hash(newPassword, 12);
  await db.user.update({
    where: { id: session.user.id },
    data: { password: hashed, mustChangePassword: false },
  });
  await revokeAllForUser(session.user.id);
  await recordAudit({
    actorId: session.user.id,
    actorName: await getActorName(session.user.id),
    action: "user.password_changed",
    targetType: "user",
    targetId: session.user.id,
    targetName: user.name,
  });
  return {};
}

export async function updateCurrentUserName(
  name: string,
): Promise<{ error?: string }> {
  const guard = await getManagerOrError();
  if (!guard.ok) return { error: "Only an admin can change your name" };
  const parsed = userNameSchema.safeParse(name);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Invalid name" };
  const trimmed = parsed.data;
  await db.user.update({
    where: { id: guard.user.id },
    data: { name: trimmed },
  });
  await recordAudit({
    actorId: guard.user.id,
    actorName: await getActorName(guard.user.id),
    action: "user.rename",
    targetType: "user",
    targetId: guard.user.id,
    targetName: trimmed,
  });
  return {};
}

export async function updateUserName(
  userId: string,
  name: string,
): Promise<{ error?: string }> {
  const guard = await getManagerOrError();
  if (!guard.ok) return { error: guard.error };
  const parsed = userNameSchema.safeParse(name);
  if (!parsed.success)
    return { error: parsed.error.issues[0]?.message ?? "Invalid name" };
  const trimmed = parsed.data;
  await db.user.update({
    where: { id: userId },
    data: { name: trimmed },
  });
  await recordAudit({
    actorId: guard.user.id,
    actorName: await getActorName(guard.user.id),
    action: "user.rename",
    targetType: "user",
    targetId: userId,
    targetName: trimmed,
  });
  return {};
}
