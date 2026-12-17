import { execSync } from 'node:child_process';
import { join } from 'node:path';

/**
 * Brings the test database schema up to date once per run. Kept free of imports from other
 * TypeScript files because Vitest loads global setup through Node's CommonJS loader.
 */
export default function setup(): void {
  const url =
    process.env['TEST_DATABASE_URL'] ??
    `postgresql://${process.env['USER'] ?? 'postgres'}@localhost:5432/cinescale_test`;
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to migrate non-test database "${dbName}"`);
  }
  execSync('npx prisma migrate deploy', {
    cwd: join(__dirname, '..', '..'),
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
