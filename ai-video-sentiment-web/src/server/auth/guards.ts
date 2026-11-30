import "server-only";
import { auth } from "~/server/auth";
import type { Role } from "~/types/roles";

export type AuthedUser = { id: string; role: Role };

export async function currentUser(): Promise<AuthedUser | null> {
  const session = await auth();
  if (!session?.user?.id) return null;
  return { id: session.user.id, role: session.user.role };
}

// require*() throws, get*OrError() returns a result for forms. Don't mix them in one action.

export async function requireManager(): Promise<AuthedUser> {
  const user = await currentUser();
  if (!user || user.role !== "MANAGER") throw new Error("Unauthorized");
  return user;
}

export async function requireMutator(): Promise<AuthedUser> {
  const user = await currentUser();
  if (!user) throw new Error("Unauthorized");
  if (user.role === "DIRECTOR") throw new Error("Directors have view-only access");
  return user;
}

// A union so a missing user can't accidentally read as "see everything".
export type AccessScope =
  | { kind: "unauthenticated" }
  | { kind: "all" }
  | { kind: "own"; userId: string };

export async function getAccessScope(): Promise<AccessScope> {
  const user = await currentUser();
  if (!user) return { kind: "unauthenticated" };
  return user.role === "STAFF"
    ? { kind: "own", userId: user.id }
    : { kind: "all" };
}

export async function requireScopeUserId(): Promise<string | null> {
  const scope = await getAccessScope();
  if (scope.kind === "unauthenticated") throw new Error("Unauthorized");
  return scope.kind === "own" ? scope.userId : null;
}

export async function getManagerOrError(): Promise<
  { ok: true; user: AuthedUser } | { ok: false; error: string }
> {
  const user = await currentUser();
  if (!user) return { ok: false, error: "Unauthorized" };
  if (user.role !== "MANAGER") return { ok: false, error: "Unauthorized" };
  return { ok: true, user };
}

export async function getMutatorOrError(): Promise<
  { ok: true; user: AuthedUser } | { ok: false; error: string }
> {
  const user = await currentUser();
  if (!user) return { ok: false, error: "Unauthorized" };
  if (user.role === "DIRECTOR")
    return { ok: false, error: "Directors have view-only access" };
  return { ok: true, user };
}
