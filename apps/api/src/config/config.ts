import { z } from 'zod';

/** Typed, validated runtime configuration. Fails fast at boot if anything is malformed. */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(200).default(20),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(60 * 60 * 12),
  HOLD_TTL_SECONDS: z.coerce.number().int().min(1).max(3600).default(480),
  HOLD_SWEEP_INTERVAL_MS: z.coerce.number().int().min(10).default(1000),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(10).default(250),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(8),
  /** Customers may cancel a confirmed booking until this many minutes before showtime. */
  CANCELLATION_CUTOFF_MINUTES: z.coerce.number().int().min(0).default(120),
  PAYMENT_WEBHOOK_SECRET: z.string().min(16),
  /** Requests per minute per client IP. */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(600),
  ALLOWED_ORIGINS: z
    .string()
    .default('http://localhost:3000')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    ),
  /** Background workers (hold sweeper, outbox relay). Disable in pure HTTP test runs. */
  WORKERS_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  return parsed.data;
}

export const APP_CONFIG = Symbol('APP_CONFIG');
