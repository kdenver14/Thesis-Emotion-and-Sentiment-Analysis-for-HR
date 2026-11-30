import "server-only";
import { PrismaAdapter } from "@auth/prisma-adapter";
import {
  CredentialsSignin,
  type DefaultSession,
  type NextAuthConfig,
} from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { cookies } from "next/headers";
import { loginSchema } from "~/schemas/auth";
import bcrypt from "bcryptjs";
import { asRole, type Role } from "~/types/roles";

import { db } from "~/server/db";
import { consumeToken } from "~/server/repositories/verificationToken";
import { validateTrustedDevice } from "~/server/repositories/trustedDevice";
import { getAccountState } from "~/server/repositories/user";

// Not an authjs.* cookie, so signOut() leaves it and "remember me" survives logout.
export const TRUST_COOKIE = "bh.td";

// cookies() throws outside a request. Treat that as no trusted device.
async function readTrustCookie(): Promise<string | null> {
  try {
    return (await cookies()).get(TRUST_COOKIE)?.value ?? null;
  } catch {
    return null;
  }
}

declare module "next-auth" {
  interface Session extends DefaultSession {
    user: {
      id: string;
      role: Role;
    } & DefaultSession["user"];
  }

  interface User {
    role?: string;
  }
}

// Shows up as ?code=unverified so the login page can tell it apart from a bad password.
class EmailNotVerifiedError extends CredentialsSignin {
  code = "unverified";
}

// Blocks a direct signIn() that skips the 2FA step.
class TwoFactorRequiredError extends CredentialsSignin {
  code = "2fa_required";
}

export const authConfig = {
  pages: {
    signIn: "/login",
  },
  providers: [
    Credentials({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        try {
          const { email, password, proof } = loginSchema.parse(credentials);

          const user = await db.user.findUnique({
            where: { email },
          });

          if (!user?.password) {
            return null;
          }

          const isValid = await bcrypt.compare(password, user.password);

          if (!isValid) {
            return null;
          }

          if (!user.emailVerified) {
            throw new EmailNotVerifiedError();
          }

          if (user.archivedAt) {
            return null;
          }

          const sessionUser = {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
          };

          // The proof is single use and bound to this user, so it can't be replayed or used on another account.
          if (proof) {
            const bound = await consumeToken(proof);
            if (bound?.purpose === "loginproof" && bound.userId === user.id) {
              return sessionUser;
            }
            throw new TwoFactorRequiredError();
          }

          // A remembered device can skip the code, but only for this same user.
          const trust = await readTrustCookie();
          if (trust && (await validateTrustedDevice(trust, user.id))) {
            return sessionUser;
          }

          throw new TwoFactorRequiredError();
        } catch (error) {
          // Let our CredentialsSignin codes (unverified, 2fa_required) through.
          // Everything else is a generic invalid login.
          if (error instanceof CredentialsSignin) throw error;
          return null;
        }
      },
    }),
  ],
  session: {
    strategy: "jwt",
  },
  adapter: PrismaAdapter(db),
  callbacks: {
    jwt: async ({ token, user, trigger, session }) => {
      if (user) {
        (token as { role?: Role }).role = asRole(user.role);
        // Sign-in time. Can't use iat, it changes on every refresh.
        (token as { authAt?: number }).authAt = Date.now();
      }
      if (
        trigger === "update" &&
        typeof (session as { name?: unknown })?.name === "string"
      ) {
        token.name = (session as { name: string }).name;
      }
      // Edge middleware can't run Prisma, so only Node re-reads the account. Null ends the session.
      if (process.env.NEXT_RUNTIME === "nodejs" && token.sub) {
        const account = await getAccountState(token.sub);
        if (!account || account.archived) return null;
        // Cookies from before the last archive stay dead after a restore.
        const authAt = (token as { authAt?: unknown }).authAt;
        if (
          account.sessionsRevokedAt &&
          !(
            typeof authAt === "number" &&
            authAt > account.sessionsRevokedAt.getTime()
          )
        ) {
          return null;
        }
        (token as { role?: Role }).role = account.role;
      }
      return token;
    },
    session: ({ session, token }) => ({
      ...session,
      user: {
        ...session.user,
        id: token.sub,
        role: asRole((token as { role?: unknown }).role),
      },
    }),
  },
} satisfies NextAuthConfig;
