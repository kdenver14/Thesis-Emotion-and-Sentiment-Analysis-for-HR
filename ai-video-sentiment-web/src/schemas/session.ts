import { z } from "zod";
import { SESSION_TYPES } from "~/types/analysis";
import { dayKey } from "~/lib/periods";
import { PHONE_FORMAT_MESSAGE, STORED_PHONE_PATTERN } from "~/lib/phone";

export const FUTURE_DATE_MESSAGE =
  "A recorded session cannot have a future date";
const MAX_YEAR = 9999;
export const SESSION_TITLE_MAX = 100;

export const sessionMetadataSchema = z.object({
  title: z
    .string()
    .min(1, "Title is required")
    .max(
      SESSION_TITLE_MAX,
      `Title must be ${SESSION_TITLE_MAX} characters or fewer`,
    ),
  sessionType: z.enum(SESSION_TYPES),
  employeeId: z.string().max(64).optional(),
  sessionDate: z
    .string()
    .refine((v) => !Number.isNaN(Date.parse(v)), "Invalid session date")
    // A recording already happened, so today (Manila) is the latest allowed.
    .refine((v) => {
      const d = new Date(v);
      // Day keys compare as text, fine for 4-digit years.
      return (
        Number.isNaN(d.getTime()) ||
        (d.getUTCFullYear() < MAX_YEAR && dayKey(d) <= dayKey(new Date()))
      );
    }, FUTURE_DATE_MESSAGE)
    .optional(),
  interviewerName: z.string().max(200).optional(),
});

export const sessionFiltersSchema = z.object({
  employeeId: z.string().max(64).optional(),
  sessionType: z.enum(SESSION_TYPES).optional(),
  from: z.date().optional(),
  to: z.date().optional(),
});

// Capped so nobody can send a huge id list.
export const sessionIdsSchema = z
  .array(z.string().min(1).max(64))
  .min(1)
  .max(100);

// At least 2 for a meeting, capped and deduped.
const MAX_MEETING_PARTICIPANTS = 20;
export const meetingParticipantsSchema = z
  .array(z.string().min(1).max(64))
  .min(2, "A meeting needs at least 2 participants")
  .max(
    MAX_MEETING_PARTICIPANTS,
    `At most ${MAX_MEETING_PARTICIPANTS} participants`,
  )
  .refine((ids) => new Set(ids).size === ids.length, "Duplicate participant");

export const speakerBindingSchema = z.object({
  employeeId: z.string().min(1).max(64),
  speakerLabel: z.string().min(1).max(200).nullable(),
});

export const onboardingCandidateSchema = z.object({
  name: z.string().min(1, "Candidate name is required").max(200),
  position: z.string().max(200).optional(),
  email: z.string().email().optional().or(z.literal("")),
  phone: z
    .string()
    .regex(STORED_PHONE_PATTERN, PHONE_FORMAT_MESSAGE)
    .optional(),
});

export type SessionMetadataSchema = z.infer<typeof sessionMetadataSchema>;
export type OnboardingCandidateSchema = z.infer<
  typeof onboardingCandidateSchema
>;
