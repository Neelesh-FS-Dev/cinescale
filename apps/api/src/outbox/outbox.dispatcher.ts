import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';

import { PaymentsService } from '../payments/payments.service';
import { OUTBOX_EVENTS } from './outbox.service';

export interface DispatchableEvent {
  id: string;
  aggregateId: string;
  type: string;
  payload: unknown;
}

const refundPayload = z.object({ paymentId: z.uuid() });

/**
 * Routes outbox events to their consumers. Consumers must be idempotent, because delivery is
 * at least once. Notification consumers are logged here as stand-ins for email/SMS/push.
 */
@Injectable()
export class OutboxDispatcher {
  private readonly logger = new Logger('OutboxDispatcher');

  constructor(private readonly payments: PaymentsService) {}

  async dispatch(event: DispatchableEvent): Promise<void> {
    switch (event.type) {
      case OUTBOX_EVENTS.PAYMENT_REFUND_REQUESTED: {
        const payload = refundPayload.parse(event.payload);
        await this.payments.refundPayment(payload.paymentId);
        return;
      }
      case OUTBOX_EVENTS.BOOKING_RESERVED:
      case OUTBOX_EVENTS.BOOKING_CONFIRMED:
      case OUTBOX_EVENTS.BOOKING_EXPIRED:
      case OUTBOX_EVENTS.BOOKING_CANCELLED:
      case OUTBOX_EVENTS.BOOKING_FAILED:
        this.logger.log(`${event.type} booking=${event.aggregateId}`);
        return;
      default:
        this.logger.warn(`no consumer registered for ${event.type} (event ${event.id})`);
    }
  }
}
