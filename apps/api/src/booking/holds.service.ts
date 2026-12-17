import { Inject, Injectable } from '@nestjs/common';
import type { Booking, CreateHoldRequest } from '@cinescale/contracts';

import { type AppConfig, APP_CONFIG } from '../config/config';
import { Errors } from '../common/app-error';
import { dbNow, lockShowSeats, TX_OPTIONS, type Tx } from '../common/db';
import {
  IdempotencyService,
  hashRequest,
  type IdempotentOutcome,
} from '../idempotency/idempotency.service';
import { OutboxService, OUTBOX_EVENTS } from '../outbox/outbox.service';
import { PrismaService } from '../prisma/prisma.service';
import { isSeatReservable } from './state-machines';
import { bookingViewInclude, toBookingDto } from './booking-view';

export const HOLD_ROUTE = 'POST /shows/:showId/holds';

/**
 * Seat reservation: the heart of the system. Makes N seats for one show belong to one new
 * booking atomically, or changes nothing at all.
 *
 * Correctness rests on three things working together:
 *  1. Row locks on the inventory rows, acquired in a deterministic order (see lockShowSeats).
 *  2. Re-checking availability *after* taking the lock, never before.
 *  3. A database CHECK constraint that rejects any seat row in an impossible state.
 */
@Injectable()
export class HoldsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly outbox: OutboxService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async reserve(
    actorId: string,
    showId: string,
    body: CreateHoldRequest,
    idempotencyKey: string,
  ): Promise<IdempotentOutcome<Booking>> {
    const scope = {
      userId: actorId,
      key: idempotencyKey,
      route: HOLD_ROUTE,
      requestHash: hashRequest({ showId, seatIds: [...body.seatIds].sort() }),
    };
    return this.prisma.$transaction(
      (tx) =>
        this.idempotency.run(tx, scope, async () => ({
          status: 201,
          body: await this.reserveInTx(tx, actorId, showId, body.seatIds),
        })),
      TX_OPTIONS,
    );
  }

  private async reserveInTx(
    tx: Tx,
    userId: string,
    showId: string,
    seatIds: readonly string[],
  ): Promise<Booking> {
    const now = await dbNow(tx);

    const show = await tx.show.findUnique({
      where: { id: showId },
      include: { prices: true },
    });
    if (!show) throw Errors.notFound('Show');
    if (show.startsAt.getTime() <= now.getTime()) {
      throw Errors.conflict('This show has already started');
    }

    const locked = await lockShowSeats(tx, showId, seatIds);
    if (locked.length !== seatIds.length) throw Errors.seatNotFound();

    const unavailable = locked.filter((seat) => !isSeatReservable(seat, now));
    if (unavailable.length > 0) {
      throw Errors.seatsUnavailable(unavailable.map((s) => `${s.row}${s.number}`));
    }

    const priceByCategory = new Map(show.prices.map((p) => [p.category, p.amountMinor]));
    const lines = locked.map((seat) => {
      const amountMinor = priceByCategory.get(seat.category);
      if (amountMinor === undefined) {
        throw Errors.conflict(`No price configured for ${seat.category} seats on this show`);
      }
      return { seatId: seat.seatId, showSeatId: seat.showSeatId, amountMinor };
    });
    const totalMinor = lines.reduce((sum, line) => sum + line.amountMinor, 0);

    const expiresAt = new Date(now.getTime() + this.config.HOLD_TTL_SECONDS * 1000);

    const booking = await tx.booking.create({
      data: {
        userId,
        showId,
        status: 'RESERVED',
        seatCount: lines.length,
        totalMinor,
        expiresAt,
        seats: {
          create: lines.map((line) => ({
            seatId: line.seatId,
            showId,
            amountMinor: line.amountMinor,
          })),
        },
      },
    });

    await tx.showSeat.updateMany({
      where: { id: { in: lines.map((line) => line.showSeatId) } },
      data: {
        status: 'HELD',
        bookingId: booking.id,
        heldUntil: expiresAt,
        version: { increment: 1 },
      },
    });

    await this.outbox.enqueue(tx, {
      aggregateId: booking.id,
      type: OUTBOX_EVENTS.BOOKING_RESERVED,
      payload: {
        bookingId: booking.id,
        showId,
        seatCount: lines.length,
        expiresAt: expiresAt.toISOString(),
      },
    });

    const view = await tx.booking.findUniqueOrThrow({
      where: { id: booking.id },
      include: bookingViewInclude,
    });
    return toBookingDto(view);
  }
}
