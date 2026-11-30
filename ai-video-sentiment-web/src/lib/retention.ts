import { addMonths, subMonths } from "date-fns";

// Six months covers reapplications or disputes, then the interview is deleted.
export const REJECTED_CANDIDATE_RETENTION_MONTHS = 6;

// date-fns clamps month ends, e.g. Aug 31 to Feb 28.
export function candidateDeletionDate(rejectedAt: Date): Date {
  return addMonths(rejectedAt, REJECTED_CANDIDATE_RETENTION_MONTHS);
}

export function rejectionPurgeCutoff(now: Date): Date {
  return subMonths(now, REJECTED_CANDIDATE_RETENTION_MONTHS);
}
