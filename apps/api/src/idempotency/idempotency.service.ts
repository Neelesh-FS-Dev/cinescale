import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';

import { Errors } from '../common/app-error';
import type { Tx } from '../common/db';

export interface IdempotencyScope {
  userId: string;
  key: string;
  route: string;
  /** Hash of the canonical request body. A key reused with a different body is rejected. */
  requestHash: string;
}

export interface IdempotentOutcome<T> {
  status: number;
  body: T;
  /** True when the response was replayed from an earlier successful request. */
  replayed: boolean;
}

export function hashRequest(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(value)))
    .digest('hex');
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonicalize(v)]),
    );
  }
  return value;
}

/**
 * Runs `work` at most once per (user, Idempotency-Key). The key row is inserted in the same
 * transaction as the work:
 *  - a concurrent duplicate blocks on the unique index until the first transaction finishes,
 *    then sees the stored response and replays it;
 *  - if the work fails, the whole transaction (including the key row) rolls back, so the client
 *    may retry with the same key.
 */
@Injectable()
export class IdempotencyService {
  async run<T>(
    tx: Tx,
    scope: IdempotencyScope,
    work: () => Promise<{ status: number; body: T }>,
  ): Promise<IdempotentOutcome<T>> {
    const { count } = await tx.idempotencyKey.createMany({
      data: [
        {
          userId: scope.userId,
          key: scope.key,
          route: scope.route,
          requestHash: scope.requestHash,
        },
      ],
      skipDuplicates: true,
    });

    if (count === 0) {
      const existing = await tx.idempotencyKey.findUniqueOrThrow({
        where: { userId_key: { userId: scope.userId, key: scope.key } },
      });
      if (existing.requestHash !== scope.requestHash || existing.route !== scope.route) {
        throw Errors.idempotencyKeyReused();
      }
      if (existing.statusCode === null || existing.response === null) {
        throw Errors.conflict('A request with this Idempotency-Key is still being processed');
      }
      return {
        status: existing.statusCode,
        body: existing.response as T,
        replayed: true,
      };
    }

    const result = await work();
    await tx.idempotencyKey.update({
      where: { userId_key: { userId: scope.userId, key: scope.key } },
      data: {
        statusCode: result.status,
        response: result.body as Prisma.InputJsonValue,
      },
    });
    return { status: result.status, body: result.body, replayed: false };
  }
}
