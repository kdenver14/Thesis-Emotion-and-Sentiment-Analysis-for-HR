"use server";

import { revalidatePath } from "next/cache";
import { requireMutator, requireScopeUserId } from "~/server/auth/guards";
import {
  getSessionById,
  updateSessionEmployee,
  markCandidatePromoted,
  setCandidateRejected,
  clearCandidateRejection,
} from "~/server/repositories/session";
import { createEmployee } from "~/server/repositories/employee";

export async function promoteCandidateToEmployee(
  sessionId: string,
): Promise<{ employeeId?: string; error?: string }> {
  const actor = await requireMutator();
  const scopeUserId = await requireScopeUserId();

  const session = await getSessionById(sessionId, scopeUserId);
  const candidate = session?.onboardingCandidate;
  if (!session || !candidate) {
    return { error: "This session has no interview candidate" };
  }
  if (candidate.promotedEmployeeId) {
    // Already promoted, probably from a stale tab.
    return { employeeId: candidate.promotedEmployeeId };
  }
  if (candidate.rejectedAt) {
    return { error: "Undo the rejection first" };
  }

  const employee = await createEmployee(actor.id, {
    name: candidate.name,
    email: candidate.email ?? undefined,
    phone: candidate.phone ?? undefined,
    status: "Active",
  });

  await updateSessionEmployee(sessionId, scopeUserId, employee.id);
  await markCandidatePromoted(sessionId, scopeUserId, employee.id);

  revalidatePath(`/dashboard/${sessionId}`);
  return { employeeId: employee.id };
}

export async function rejectCandidate(
  sessionId: string,
): Promise<{ error?: string }> {
  await requireMutator();
  const scopeUserId = await requireScopeUserId();

  const session = await getSessionById(sessionId, scopeUserId);
  const candidate = session?.onboardingCandidate;
  if (!session || !candidate) {
    return { error: "This session has no interview candidate" };
  }
  if (candidate.promotedEmployeeId) {
    return { error: "This candidate was already promoted to an employee" };
  }
  if (candidate.rejectedAt) {
    // Already rejected. Don't reset the clock.
    return {};
  }

  await setCandidateRejected(sessionId, scopeUserId, new Date());
  revalidatePath(`/dashboard/${sessionId}`);
  return {};
}

export async function undoCandidateRejection(
  sessionId: string,
): Promise<{ error?: string }> {
  await requireMutator();
  const scopeUserId = await requireScopeUserId();

  await clearCandidateRejection(sessionId, scopeUserId);
  revalidatePath(`/dashboard/${sessionId}`);
  return {};
}
