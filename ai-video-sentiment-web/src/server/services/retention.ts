import { deleteExpiredRejectedCandidateSessions } from "~/server/repositories/session";
import { rejectionPurgeCutoff } from "~/lib/retention";

export async function purgeExpiredRejectedCandidateSessions(): Promise<number> {
  const cutoff = rejectionPurgeCutoff(new Date());
  return deleteExpiredRejectedCandidateSessions(cutoff);
}
