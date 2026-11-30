import "server-only";
import { createHash, randomBytes } from "crypto";
import { db } from "~/server/db";

// Only a hash of the cookie secret is stored.

export const TRUSTED_DEVICE_TTL_MS = 30 * 24 * 60 * 60_000;

function hashSecret(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export async function issueTrustedDevice(userId: string): Promise<string> {
  const raw = randomBytes(32).toString("base64url");
  await db.trustedDevice.create({
    data: {
      userId,
      tokenHash: hashSecret(raw),
      expires: new Date(Date.now() + TRUSTED_DEVICE_TTL_MS),
    },
  });
  return raw;
}

export async function validateTrustedDevice(
  raw: string,
  userId: string,
): Promise<boolean> {
  const row = await db.trustedDevice.findUnique({
    where: { tokenHash: hashSecret(raw) },
  });
  if (!row || row.userId !== userId) return false;

  if (row.expires.getTime() < Date.now()) {
    await db.trustedDevice.delete({ where: { id: row.id } });
    return false;
  }

  await db.trustedDevice.update({
    where: { id: row.id },
    data: { lastUsedAt: new Date() },
  });
  return true;
}

export async function revokeAllForUser(userId: string): Promise<void> {
  await db.trustedDevice.deleteMany({ where: { userId } });
}
