import { PrismaPg } from '@prisma/adapter-pg';

/**
 * Every Prisma client in the project (server, tests, seed) must go through this factory.
 * Each pooled session is pinned to UTC: a naive timestamp written from a session in another
 * timezone is stored hours off, and expiry comparisons then disagree across clients.
 */
export function createPgAdapter(connectionString: string, max = 10): PrismaPg {
  return new PrismaPg({
    connectionString,
    max,
    options: '-c timezone=UTC',
  });
}
