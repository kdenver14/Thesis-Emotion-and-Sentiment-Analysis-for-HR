import { z } from "zod";

export const loginSchema = z.object({
  email: z.string().email("Invalid email address"),
  password: z.string().min(8, "Password must be at least 8 characters long"),
  // Only set by the signIn() call after a verified code.
  proof: z.string().optional(),
});

export type LoginSchema = z.infer<typeof loginSchema>;

export const userNameSchema = z
  .string()
  .trim()
  .min(1, "Name is required")
  .max(200, "Name must be 200 characters or fewer")
  .regex(
    /^[\p{L}\p{M} .'\u2019-]+$/u,
    "Only letters, spaces, hyphens (-), apostrophes (') and periods (.) are allowed",
  );

// bcrypt ignores anything past 72 bytes.
export const PASSWORD_MAX = 72;
export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(PASSWORD_MAX, `Password must be ${PASSWORD_MAX} characters or fewer`);
