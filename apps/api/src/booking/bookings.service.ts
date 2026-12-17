import { Inject, Injectable } from '@nestjs/common';
import type { Booking } from '@cinescale/contracts';

import type { Actor } from '../auth/types';
import { type AppConfig, APP_CONFIG } from '../config/config';
import { Errors } from '../common/app-error';
import {
  dbNow,
  lockBooking,
  lockPaymentByBookingId,
  lockSeatsOfBookings,
  TX_OPTIONS,
  type Tx,
} from '../common/db';
import { OutboxService, OUTBOX_EVENTS } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { PaymentsService } from '../payments/payments.service';
import { bookingViewInclude, toBookingDto } from './booking-view';
import { assertBookingTransition } from './state-machines';

const LIST_LIMIT = 50;

@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly payments: PaymentsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Owners see their bookings; super admins see any. Others get NOT_FOUND, not FORBIDDEN, so ids cannot be probed. */
  async getForActor(actor: Actor, bookingId: string): Promise<Booking> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: bookingViewInclude,
    });
    if (!booking || !this.canAccess(actor, booking.userId)) throw Errors.notFound('Booking');
    return toBookingDto(booking);
  }

  async listForUser(userId: string): Promise<Booking[]> {
    const bookings = await this.prisma.booking.findMany({
      where: { userId },
      include: bookingViewInclude,
      orderBy: { createdAt: 'desc' },
      take: LIST_LIMIT,
    });
    return bookings.map(toBookingDto);
  }

  /**
   * Cancels a booking. A RESERVED booking releases its seats. A CONFIRMED booking releases its seats
   * and, if the cutoff has not passed, queues a refund. Cancelling twice is a no-op.
   */
  async cancel(actor: Actor, bookingId: string): Promise<Booking> {
    await this.prisma.$transaction(async (tx) => {
      // Lock order: payment -> booking -> seats, matching the webhook path.
      await lockPaymentByBookingId(tx, bookingId);
      const booking = await lockBooking(tx, bookingId);
      if (!booking || !this.canAccess(actor, booking.userId)) throw Errors.notFound('Booking');
      if (booking.status === 'CANCELLED') return;

      const now = await dbNow(tx);
      if (booking.status === 'CONFIRMED') {
        const show = await tx.show.findUniqueOrThrow({ where: { id: booking.showId } });
        const cutoffMs = this.config.CANCELLATION_CUTOFF_MINUTES * 60_000;
        if (show.startsAt.getTime() - now.getTime() < cutoffMs) {
          throw Errors.cancellationWindowClosed();
        }
      }
      assertBookingTransition(booking.status, 'CANCELLED');

      await lockSeatsOfBookings(tx, [bookingId]);
      await tx.showSeat.updateMany({
        where: { bookingId },
        data: { status: 'AVAILABLE', bookingId: null, heldUntil: null, version: { increment: 1 } },
      });
      await tx.booking.update({
        where: { id: bookingId },
        data: { status: 'CANCELLED', cancelledAt: now },
      });

      const payment = await tx.payment.findUnique({ where: { bookingId } });
      if (payment?.status === 'CAPTURED') {
        await this.payments.requestRefundInTx(
          tx,
          { id: payment.id, bookingId, status: payment.status, amountMinor: payment.amountMinor },
          'CUSTOMER_CANCELLED',
        );
      }
      await this.outbox.enqueue(tx, {
        aggregateId: bookingId,
        type: OUTBOX_EVENTS.BOOKING_CANCELLED,
        payload: { bookingId, refundRequested: payment?.status === 'CAPTURED' },
      });
    }, TX_OPTIONS);

    return this.getForActor(actor, bookingId);
  }

  /**
   * Expires reservations whose hold has lapsed and frees their seats. Uses SKIP LOCKED so several
   * instances can sweep concurrently without waiting on each other.
   */
  async sweepExpiredHolds(limit = 200): Promise<number> {
    return this.prisma.$transaction(async (tx: Tx) => {
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Booking"
        WHERE status = 'RESERVED' AND "expiresAt" <= now()
        ORDER BY "expiresAt"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`;
      if (due.length === 0) return 0;
      const ids = due.map((row) => row.id);

      await tx.booking.updateMany({
        where: { id: { in: ids }, status: 'RESERVED' },
        data: { status: 'EXPIRED' },
      });
      await lockSeatsOfBookings(tx, ids);
      // Only release seats still attached to these bookings. A seat already taken over by a newer
      // hold has a different bookingId and is left alone.
      await tx.showSeat.updateMany({
        where: { bookingId: { in: ids }, status: 'HELD' },
        data: { status: 'AVAILABLE', bookingId: null, heldUntil: null, version: { increment: 1 } },
      });
      for (const id of ids) {
        await this.outbox.enqueue(tx, {
          aggregateId: id,
          type: OUTBOX_EVENTS.BOOKING_EXPIRED,
          payload: { bookingId: id },
        });
      }
      return ids.length;
    }, TX_OPTIONS);
  }

  private canAccess(actor: Actor, ownerId: string): boolean {
    return actor.id === ownerId || actor.role === 'SUPER_ADMIN';
  }
}
