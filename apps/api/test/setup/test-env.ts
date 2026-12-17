import 'dotenv/config';

/**
 * Resolves the database used by tests. Refuses anything that is not a *_test database so a
 * misconfigured run can never truncate development data.
 */
export function testDatabaseUrl(): string {
  const url =
    process.env['TEST_DATABASE_URL'] ??
    `postgresql://${process.env['USER'] ?? 'postgres'}@localhost:5432/cinescale_test`;
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to run tests against non-test database "${dbName}"`);
  }
  return url;
}

export const TEST_DEFAULTS: Record<string, string> = {
  NODE_ENV: 'test',
  JWT_SECRET: 'test-only-secret-that-is-longer-than-32-characters',
  PAYMENT_WEBHOOK_SECRET: 'test-webhook-secret-0123456789',
  WORKERS_ENABLED: 'false',
  RATE_LIMIT_PER_MINUTE: '1000000',
  HOLD_TTL_SECONDS: '480',
  CANCELLATION_CUTOFF_MINUTES: '120',
  DATABASE_POOL_MAX: '20',
  ALLOWED_ORIGINS: 'http://localhost:3000',
};
