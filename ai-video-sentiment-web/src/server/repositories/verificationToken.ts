import "server-only";
import { createHash, randomBytes, randomInt, timingSafeEqual } from "crypto";
import { db } from "~/server/db";

// Only SHA-256 hashes are stored. Codes are salted with the user id so they
// can't collide on the unique index.

export type TokenPurpose =
  | "verify"
  | "reset"
  | "pwchange"
  | "login"
  | "loginproof";

export const TOKEN_TTL_MS: Record<TokenPurpose, number> = {
  verify: 15 * 60_000,
  reset: 15 * 60_000,
  pwchange: 10 * 60_000,
  login: 10 * 60_000,
  // Handoff from the verified code to authorize(). Single use, short TTL.
  loginproof: 90_000,
};

const RESEND_COOLDOWN_MS = 60_000;
const CODE_MAX_ATTEMPTS = 5;

export type CodeResult = "ok" | "invalid" | "expired" | "locked";

export class TokenRateLimitError extends Error {
  constructor() {
    super("Please wait a minute before requesting another email.");
    this.name = "TokenRateLimitError";
  }
}

function hashSecret(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

function identifierFor(purpose: TokenPurpose, userId: string): string {
  return `${purpose}:${userId}`;
}

function parseIdentifier(
  identifier: string,
): { purpose: TokenPurpose; userId: string } | null {
  const sep = identifier.indexOf(":");
  if (sep === -1) return null;
  const purpose = identifier.slice(0, sep);
  const userId = identifier.slice(sep + 1);
  if (
    (purpose !== "verify" && purpose !== "reset" && purpose !== "loginproof") ||
    !userId
  )
    return null;
  return { purpose, userId };
}

// Issue time is expires minus the TTL, so no extra column.
async function enforceCooldown(
  identifier: string,
  ttlMs: number,
): Promise<void> {
  const newest = await db.verificationToken.findFirst({
    where: { identifier },
    orderBy: { expires: "desc" },
    select: { expires: true },
  });
  if (newest) {
    const issuedAtMs = newest.expires.getTime() - ttlMs;
    if (Date.now() - issuedAtMs < RESEND_COOLDOWN_MS) {
      throw new TokenRateLimitError();
    }
  }
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export async function issueToken(
  purpose: TokenPurpose,
  userId: string,
): Promise<string> {
  const identifier = identifierFor(purpose, userId);
  const ttlMs = TOKEN_TTL_MS[purpose];

  await enforceCooldown(identifier, ttlMs);

  const raw = randomBytes(32).toString("base64url");
  await db.$transaction([
    db.verificationToken.deleteMany({ where: { identifier } }),
    db.verificationToken.create({
      data: {
        identifier,
        token: hashSecret(raw),
        expires: new Date(Date.now() + ttlMs),
      },
    }),
  ]);
  return raw;
}

export async function consumeToken(
  raw: string,
): Promise<{ purpose: TokenPurpose; userId: string } | null> {
  const token = hashSecret(raw);
  return db.$transaction(async (tx) => {
    const row = await tx.verificationToken.findUnique({ where: { token } });
    if (!row) return null;
    await tx.verificationToken.deleteMany({ where: { token } });
    if (row.expires.getTime() < Date.now()) return null;
    return parseIdentifier(row.identifier);
  });
}

// Like consumeToken, but doesn't use the token up.
export async function peekToken(
  raw: string,
): Promise<{ purpose: TokenPurpose; userId: string } | null> {
  const row = await db.verificationToken.findUnique({
    where: { token: hashSecret(raw) },
  });
  if (!row || row.expires.getTime() < Date.now()) return null;
  return parseIdentifier(row.identifier);
}

export async function invalidateTokens(
  purpose: TokenPurpose,
  userId: string,
): Promise<void> {
  await db.verificationToken.deleteMany({
    where: { identifier: identifierFor(purpose, userId) },
  });
}

export async function issueCode(
  purpose: TokenPurpose,
  userId: string,
): Promise<string> {
  const identifier = identifierFor(purpose, userId);
  const ttlMs = TOKEN_TTL_MS[purpose];

  await enforceCooldown(identifier, ttlMs);

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.$transaction([
    db.verificationToken.deleteMany({ where: { identifier } }),
    db.verificationToken.create({
      data: {
        identifier,
        token: hashSecret(`${userId}:${code}`),
        expires: new Date(Date.now() + ttlMs),
      },
    }),
  ]);
  return code;
}

// Expired or locked codes stay until the next one is issued, so retries get the same answer.
export async function verifyCode(
  purpose: TokenPurpose,
  userId: string,
  code: string,
): Promise<CodeResult> {
  const identifier = identifierFor(purpose, userId);
  const row = await db.verificationToken.findFirst({ where: { identifier } });
  if (!row) return "invalid";

  if (row.expires.getTime() < Date.now()) return "expired";

  // Spend the attempt before comparing, so parallel guesses each cost one.
  const claimed = await db.verificationToken.updateMany({
    where: { token: row.token, attempts: { lt: CODE_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (claimed.count === 0) return "locked";

  if (timingSafeEqualHex(row.token, hashSecret(`${userId}:${code}`))) {
    await db.verificationToken.deleteMany({ where: { identifier } });
    return "ok";
  }
  return row.attempts + 1 >= CODE_MAX_ATTEMPTS ? "locked" : "invalid";
}
