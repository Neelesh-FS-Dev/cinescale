import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import type { Tx } from '../common/db';

/** Event types written to the outbox. Consumers switch on these strings. */
export const OUTBOX_EVENTS = {
  BOOKING_RESERVED: 'booking.reserved',
  BOOKING_CONFIRMED: 'booking.confirmed',
  BOOKING_EXPIRED: 'booking.expired',
  BOOKING_CANCELLED: 'booking.cancelled',
  BOOKING_FAILED: 'booking.failed',
  PAYMENT_REFUND_REQUESTED: 'payment.refund_requested',
} as const;

export type OutboxEventType = (typeof OUTBOX_EVENTS)[keyof typeof OUTBOX_EVENTS];

export interface OutboxEnvelope {
  aggregateId: string;
  type: OutboxEventType;
  payload: Prisma.InputJsonValue;
}

/**
 * Transactional outbox writer. Call it inside the same transaction as the state change.
 * If the transaction rolls back, the event disappears with it; if it commits, the relay will
 * deliver the event at least once.
 */
@Injectable()
export class OutboxService {
  async enqueue(tx: Tx, event: OutboxEnvelope): Promise<void> {
    await tx.outboxEvent.create({
      data: {
        aggregateId: event.aggregateId,
        type: event.type,
        payload: event.payload,
      },
    });
  }
}
