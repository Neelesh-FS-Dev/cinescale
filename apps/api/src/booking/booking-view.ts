import type { Booking } from '@cinescale/contracts';
import type { Prisma } from '@prisma/client';

/** Everything needed to render a booking, loaded in one query. */
export const bookingViewInclude = {
  seats: { include: { seat: true } },
  show: { include: { movie: true, screen: { include: { theatre: true } } } },
  payment: true,
} satisfies Prisma.BookingInclude;

export type BookingView = Prisma.BookingGetPayload<{ include: typeof bookingViewInclude }>;

export function toBookingDto(b: BookingView): Booking {
  const seats = b.seats
    .map((s) => ({ row: s.seat.row, number: s.seat.number }))
    .sort((a, b2) => a.row.localeCompare(b2.row) || a.number - b2.number)
    .map((s) => `${s.row}${s.number}`);

  return {
    id: b.id,
    showId: b.showId,
    status: b.status,
    seatCount: b.seatCount,
    totalMinor: b.totalMinor,
    seats,
    movieTitle: b.show.movie.title,
    theatreName: b.show.screen.theatre.name,
    screenName: b.show.screen.name,
    startsAt: b.show.startsAt.toISOString(),
    expiresAt: b.expiresAt ? b.expiresAt.toISOString() : null,
    confirmedAt: b.confirmedAt ? b.confirmedAt.toISOString() : null,
    cancelledAt: b.cancelledAt ? b.cancelledAt.toISOString() : null,
    failureReason: b.failureReason,
    lateConfirmed: b.lateConfirmed,
    payment: b.payment
      ? {
          status: b.payment.status,
          providerOrderId: b.payment.providerOrderId,
          amountMinor: b.payment.amountMinor,
        }
      : null,
    createdAt: b.createdAt.toISOString(),
  };
}
