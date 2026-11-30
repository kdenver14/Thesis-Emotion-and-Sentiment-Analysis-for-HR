"use server";

import { auth } from "~/server/auth";
import { getAuditLog, type AuditLogRow } from "~/server/repositories/audit";

// Server actions are public, so check the role here even though the page 404s.
export async function getAuditLogPage(
  page: number,
): Promise<{ entries: AuditLogRow[]; totalPages: number }> {
  const session = await auth();
  const role = session?.user?.role;
  if (role !== "MANAGER" && role !== "DIRECTOR") {
    return { entries: [], totalPages: 1 };
  }
  return getAuditLog(page);
}
