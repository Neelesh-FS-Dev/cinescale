import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Actor } from '../auth/types';
import type { PaymentOrder } from '@cinescale/contracts';
import { Prisma, type Payment } from '@prisma/client';

import { AppError, Errors } from '../common/app-error';
import { CircuitBreaker } from '../common/circuit-breaker';
import { dbNow } from '../common/db';
import { PrismaService } from '../prisma/prisma.service';
import { assertPaymentTransition } from '../booking/state-machines';
import { OutboxService, OUTBOX_EVENTS } from '../outbox/outbox.service';
import { PAYMENT_GATEWAY, type PaymentGateway } from './payment-gateway';

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly breaker: CircuitBreaker;

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
  ) {
    this.breaker = new CircuitBreaker('payment-gateway', {
      failureThreshold: 5,
      resetTimeoutMs: 10_000,
    });
  }

  /**
   * Creates (or returns the existing) provider order for a reservation. Safe to call repeatedly:
   * the Payment row is unique per booking, so concurrent checkouts converge on one order.
   */
  async checkout(actor: Actor, bookingId: string): Promise<PaymentOrder> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: { payment: true },
    });
    if (!booking || (booking.userId !== actor.id && actor.role !== 'SUPER_ADMIN')) {
      throw Errors.notFound('Booking');
    }

    const now = await this.prisma.$transaction((tx) => dbNow(tx));
    const lapsed =
      booking.status === 'RESERVED' && booking.expiresAt !== null && booking.expiresAt <= now;
    if (lapsed || booking.status === 'EXPIRED') {
      throw Errors.holdExpired();
    }
    if (booking.status !== 'RESERVED') {
      throw Errors.conflict(`Booking is ${booking.status.toLowerCase()} and cannot be paid for`);
    }

    if (booking.payment) {
      if (booking.payment.status === 'CREATED' || booking.payment.status === 'FAILED') {
        return this.toOrder(booking.id, booking.payment);
      }
      throw Errors.conflict('This booking has already been paid for');
    }

    const order = await this.callGateway(() =>
      this.gateway.createOrder({
        amountMinor: booking.totalMinor,
        currency: 'INR',
        receipt: booking.id,
      }),
    );

    try {
      const payment = await this.prisma.payment.create({
        data: {
          bookingId: booking.id,
          provider: this.gateway.name,
          providerOrderId: order.id,
          amountMinor: booking.totalMinor,
          status: 'CREATED',
        },
      });
      return this.toOrder(booking.id, payment);
    } catch (error) {
      // Lost a race with a concurrent checkout: use the order that won.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.payment.findUniqueOrThrow({
          where: { bookingId: booking.id },
        });
        return this.toOrder(booking.id, existing);
      }
      throw error;
    }
  }

  /**
   * Refunds a payment that is in REFUND_PENDING. Invoked by the outbox relay, so it may run more
   * than once for the same event; it is written to be idempotent.
   */
  async refundPayment(paymentId: string): Promise<void> {
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) {
      this.logger.warn(`refund requested for unknown payment ${paymentId}`);
      return;
    }
    if (payment.status === 'REFUNDED') return;
    if (payment.status !== 'REFUND_PENDING') {
      throw Errors.conflict(`Payment is ${payment.status}, not REFUND_PENDING`);
    }
    if (!payment.providerPaymentId) {
      throw new Error(`payment ${payment.id} has no provider payment id to refund`);
    }

    const providerPaymentId = payment.providerPaymentId;
    if (!providerPaymentId) throw new Error(`payment ${payment.id} has no provider payment id`);
    const refund = await this.callGateway(() =>
      this.gateway.refund({
        providerPaymentId,
        amountMinor: payment.amountMinor,
        idempotencyKey: payment.id,
      }),
    );

    await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'REFUND_PENDING' },
      data: { status: 'REFUNDED', providerRefundId: refund.id, refundedAt: new Date() },
    });
    this.logger.log(`refunded payment ${payment.id} (${refund.id})`);
  }

  /** Moves a captured payment into REFUND_PENDING and queues the refund. Call inside a tx. */
  async requestRefundInTx(
    tx: Prisma.TransactionClient,
    payment: { id: string; bookingId: string; status: Payment['status']; amountMinor: number },
    reason: string,
  ): Promise<void> {
    assertPaymentTransition(payment.status, 'REFUND_PENDING');
    await tx.payment.update({
      where: { id: payment.id },
      data: { status: 'REFUND_PENDING' },
    });
    await this.outbox.enqueue(tx, {
      aggregateId: payment.bookingId,
      type: OUTBOX_EVENTS.PAYMENT_REFUND_REQUESTED,
      payload: {
        paymentId: payment.id,
        bookingId: payment.bookingId,
        amountMinor: payment.amountMinor,
        reason,
      },
    });
  }

  private toOrder(bookingId: string, payment: Payment): PaymentOrder {
    return {
      bookingId,
      provider: payment.provider,
      orderId: payment.providerOrderId,
      amountMinor: payment.amountMinor,
      currency: 'INR',
    };
  }

  /** Routes provider calls through the breaker and converts every failure to a public error. */
  private async callGateway<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await this.breaker.execute(operation);
    } catch (error) {
      if (error instanceof AppError) throw error;
      this.logger.warn(`payment provider call failed: ${String(error)}`);
      throw Errors.paymentProviderUnavailable();
    }
  }
}
