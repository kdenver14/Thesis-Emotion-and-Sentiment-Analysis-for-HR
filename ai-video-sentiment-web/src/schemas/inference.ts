import { z } from "zod";

// Don't trust the Python output, check its shape before saving. Unknown keys are stripped.

const MAX_UTTERANCE_TEXT = 10_000;

const scoreSchema = z.object({
  label: z.string().min(1).max(64),
  confidence: z.number().finite(),
});

const utteranceSchema = z.object({
  start_time: z.number().finite().nonnegative(),
  end_time: z.number().finite().nonnegative(),
  text: z.string().max(MAX_UTTERANCE_TEXT),
  // null when a segment has no diarized speaker.
  speaker: z
    .string()
    .max(200)
    .nullish()
    .transform((v) => v ?? undefined),
  emotions: z.array(scoreSchema),
  sentiments: z.array(scoreSchema),
});

export const inferenceResultSchema = z.object({
  utterances: z.array(utteranceSchema),
});

export type InferenceResultSchema = z.infer<typeof inferenceResultSchema>;
