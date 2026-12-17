import { Inject, Injectable, Logger } from '@nestjs/common';
import { type PaymentWebhook, paymentWebhookSchema } from '@cinescale/contracts';

import { type AppConfig, APP_CONFIG } from '../config/config';
import { Errors } from '../common/app-error';
import {
  dbNow,
  lockBooking,
  lockPaymentByOrderId,
  lockSeatsOfBookings,
  lockShowSeats,
  TX_OPTIONS,
  type LockedBooking,
  type LockedPayment,
  type Tx,
} from '../common/db';
import { assertBookingTransition, assertPaymentTransition } from '../booking/state-machines';
import { OutboxService, OUTBOX_EVENTS } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentsService } from './payments.service';
import { verifyPayloadSignature } from './webhook-signature';

export type WebhookOutcome =
  | 'confirmed'
  | 'late_confirmed'
  | 'refund_requested'
  | 'payment_failed'
  | 'already_processed'
  | 'duplicate'
  | 'unknown_order';

/**
 * Processes provider webhooks. Every guarantee here exists because providers retry: a webhook can
 * arrive twice, out of order, or after the reservation it pays for has expired.
 *
 *  - Authenticity: HMAC over the raw body, compared in constant time.
 *  - Deduplication: the provider event id is inserted with ON CONFLICT DO NOTHING in the same
 *    transaction as the work. A second delivery blocks until the first commits, then reports
 *    `duplicate`. The work runs once.
 *  - Lock order: payment -> booking -> seat inventory (see common/db.ts).
 */
@Injectable()
export class WebhookService {
  private readonly logger = new Logger(WebhookService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly payments: PaymentsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async receive(
    rawBody: Buffer,
    signature: string | undefined,
  ): Promise<{ received: true; outcome: WebhookOutcome }> {
    if (!verifyPayloadSignature(this.config.PAYMENT_WEBHOOK_SECRET, rawBody, signature)) {
      throw Errors.invalidWebhookSignature();
    }

    let json: unknown;
    try {
      json = JSON.parse(rawBody.toString('utf8')) as unknown;
    } catch {
      throw Errors.validation('Webhook body is not valid JSON');
    }
    const parsed = paymentWebhookSchema.safeParse(json);
    if (!parsed.success) {
      throw Errors.validation('Webhook payload failed validation');
    }

    const outcome = await this.prisma.$transaction((tx) => this.apply(tx, parsed.data), TX_OPTIONS);
    if (outcome !== 'duplicate') {
      this.logger.log(`webhook ${parsed.data.id} (${parsed.data.event}) -> ${outcome}`);
    }
    return { received: true, outcome };
  }

  private async apply(tx: Tx, event: PaymentWebhook): Promise<WebhookOutcome> {
    const claimed = await tx.webhookEvent.createMany({
      data: [{ id: event.id, provider: 'sandbox', type: event.event }],
      skipDuplicates: true,
    });
    if (claimed.count === 0) return 'duplicate';

    const payment = await lockPaymentByOrderId(tx, event.payload.orderId);
    if (!payment) {
      await this.markProcessed(tx, event.id);
      return 'unknown_order';
    }

    const outcome =
      event.event === 'payment.captured'
        ? await this.onCaptured(tx, event, payment)
        : await this.onFailed(tx, payment);

    await this.markProcessed(tx, event.id);
    return outcome;
  }

  private async onFailed(tx: Tx, payment: LockedPayment): Promise<WebhookOutcome> {
    // The reservation stays open until its hold expires, so the customer can retry payment.
    if (payment.status === 'CREATED') {
      assertPaymentTransition(payment.status, 'FAILED');
      await tx.payment.update({ where: { id: payment.id }, data: { status: 'FAILED' } });
      return 'payment_failed';
    }
    return 'already_processed';
  }

  private async onCaptured(
    tx: Tx,
    event: PaymentWebhook,
    payment: LockedPayment,
  ): Promise<WebhookOutcome> {
    if (payment.status !== 'CREATED' && payment.status !== 'FAILED') {
      return 'already_processed';
    }

    const booking = await lockBooking(tx, payment.bookingId);
    if (!booking) {
      throw new Error(`payment ${payment.id} references missing booking ${payment.bookingId}`);
    }
    const now = await dbNow(tx);
    const amountMatches = payment.amountMinor === event.payload.amountMinor;
    const providerPaymentId = event.payload.paymentId;

    if (amountMatches && (booking.status === 'RESERVED' || booking.status === 'EXPIRED')) {
      const seats = await tx.bookingSeat.findMany({ where: { bookingId: booking.id } });
      const seatIds = seats.map((s) => s.seatId);
      const locked = await lockShowSeats(tx, booking.showId, seatIds);

      // We can still confirm if every seat is free, or still held by this very booking (its
      // expiry passed but the sweeper has not run yet). If another customer now owns any seat,
      // refund instead of double-booking.
      const stillOurs =
        locked.length === seatIds.length &&
        locked.every(
          (seat) =>
            seat.status === 'AVAILABLE' ||
            (seat.status === 'HELD' && seat.bookingId === booking.id),
        );
      if (stillOurs) {
        const lateConfirmed =
          booking.status === 'EXPIRED' || (booking.expiresAt !== null && booking.expiresAt <= now);
        await this.confirm(tx, {
          payment,
          booking,
          seatIds,
          lateConfirmed,
          now,
          providerPaymentId,
        });
        return lateConfirmed ? 'late_confirmed' : 'confirmed';
      }
      await this.failAndRefund(tx, {
        payment,
        booking,
        reason: 'SEATS_NO_LONGER_AVAILABLE',
        now,
        providerPaymentId,
      });
      return 'refund_requested';
    }

    // Captured money for a booking that cannot be fulfilled (cancelled, failed, or amount mismatch).
    await this.failAndRefund(tx, {
      payment,
      booking,
      reason: amountMatches ? `BOOKING_${booking.status}` : 'AMOUNT_MISMATCH',
      now,
      providerPaymentId,
    });
    return 'refund_requested';
  }

  private async confirm(
    tx: Tx,
    input: {
      payment: LockedPayment;
      booking: LockedBooking;
      seatIds: string[];
      lateConfirmed: boolean;
      now: Date;
      providerPaymentId: string;
    },
  ): Promise<void> {
    const { payment, booking, seatIds, lateConfirmed, now, providerPaymentId } = input;
    assertBookingTransition(booking.status, 'CONFIRMED');
    assertPaymentTransition(payment.status, 'CAPTURED');

    // Single statement sets status, owner and expiry together, so the CHECK constraint sees a
    // consistent row whether the seat was ours-and-held or free (late rescue).
    await tx.showSeat.updateMany({
      where: { showId: booking.showId, seatId: { in: seatIds } },
      data: { status: 'BOOKED', bookingId: booking.id, heldUntil: null, version: { increment: 1 } },
    });
    await tx.booking.update({
      where: { id: booking.id },
      data: { status: 'CONFIRMED', confirmedAt: now, lateConfirmed },
    });
    await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'CAPTURED', providerPaymentId, capturedAt: now },
    });
    await this.outbox.enqueue(tx, {
      aggregateId: booking.id,
      type: OUTBOX_EVENTS.BOOKING_CONFIRMED,
      payload: { bookingId: booking.id, lateConfirmed, amountMinor: payment.amountMinor },
    });
  }

  private async failAndRefund(
    tx: Tx,
    input: {
      payment: LockedPayment;
      booking: LockedBooking;
      reason: string;
      now: Date;
      providerPaymentId: string;
    },
  ): Promise<void> {
    const { payment, booking, reason, now, providerPaymentId } = input;

    // Free any seats this booking still holds so they are sellable again.
    await lockSeatsOfBookings(tx, [booking.id]);
    await tx.showSeat.updateMany({
      where: { bookingId: booking.id, status: 'HELD' },
      data: { status: 'AVAILABLE', bookingId: null, heldUntil: null, version: { increment: 1 } },
    });

    if (booking.status === 'RESERVED' || booking.status === 'EXPIRED') {
      assertBookingTransition(booking.status, 'FAILED');
      await tx.booking.update({
        where: { id: booking.id },
        data: { status: 'FAILED', failureReason: reason.slice(0, 120) },
      });
      await this.outbox.enqueue(tx, {
        aggregateId: booking.id,
        type: OUTBOX_EVENTS.BOOKING_FAILED,
        payload: { bookingId: booking.id, reason, at: now.toISOString() },
      });
    }

    // Money was captured, so it must go back. CREATED/FAILED -> CAPTURED is recorded first so
    // the state machine sees every step, then CAPTURED -> REFUND_PENDING via the payments service.
    assertPaymentTransition(payment.status, 'CAPTURED');
    await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'CAPTURED', providerPaymentId, capturedAt: now },
    });
    await this.payments.requestRefundInTx(
      tx,
      {
        id: payment.id,
        bookingId: booking.id,
        status: 'CAPTURED',
        amountMinor: payment.amountMinor,
      },
      reason,
    );
  }

  private async markProcessed(tx: Tx, eventId: string): Promise<void> {
    await tx.webhookEvent.update({ where: { id: eventId }, data: { processedAt: new Date() } });
  }
}
