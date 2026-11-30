import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  server: {
    AUTH_SECRET:
      process.env.NODE_ENV === "production"
        ? z.string()
        : z.string().optional(),
    DATABASE_URL: z.string().url(),
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    LOCAL_INFERENCE_URL: z.string().url().default("http://localhost:8000"),
    // Optional so the app boots without them.
    R2_ACCOUNT_ID: z.string().optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    R2_BUCKET: z.string().optional(),
    MODAL_TRIGGER_URL: z.string().url().optional(),
    MODAL_TRIGGER_TOKEN: z.string().optional(),
    INFERENCE_CALLBACK_SECRET: z.string().optional(),
    // Optional so dev and build don't need mail config.
    SMTP_HOST: z.string().default("smtp.gmail.com"),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    MAIL_FROM: z
      .string()
      .default('"Blastasia HR" <blastasia.hr.app@gmail.com>'),
    APP_URL: z.string().url().default("http://localhost:3000"),
  },

  client: {},

  /** process.env can't be destructured on edge or the client, so list each one. */
  runtimeEnv: {
    AUTH_SECRET: process.env.AUTH_SECRET,
    DATABASE_URL: process.env.DATABASE_URL,
    NODE_ENV: process.env.NODE_ENV,
    LOCAL_INFERENCE_URL: process.env.LOCAL_INFERENCE_URL,
    R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
    R2_BUCKET: process.env.R2_BUCKET,
    MODAL_TRIGGER_URL: process.env.MODAL_TRIGGER_URL,
    MODAL_TRIGGER_TOKEN: process.env.MODAL_TRIGGER_TOKEN,
    INFERENCE_CALLBACK_SECRET: process.env.INFERENCE_CALLBACK_SECRET,
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
    MAIL_FROM: process.env.MAIL_FROM,
    APP_URL: process.env.APP_URL,
  },
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  emptyStringAsUndefined: true,
});
