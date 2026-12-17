import { type BookingStatus, type PaymentStatus, type ShowSeatStatus } from '@cinescale/contracts';

import { Errors } from '../common/app-error';

/**
 * Allowed transitions, written down once. Every state change in the system goes through
 * `assertTransition`, so an illegal move (e.g. confirming a cancelled booking) is a loud error
 * instead of silent data corruption.
 */
export const BOOKING_TRANSITIONS: Readonly<Record<BookingStatus, readonly BookingStatus[]>> = {
  RESERVED: ['CONFIRMED', 'EXPIRED', 'CANCELLED', 'FAILED'],
  // Late rescue: payment arrived after expiry but the seats were still free.
  EXPIRED: ['CONFIRMED', 'FAILED'],
  CONFIRMED: ['CANCELLED'],
  CANCELLED: [],
  FAILED: [],
};

export const PAYMENT_TRANSITIONS: Readonly<Record<PaymentStatus, readonly PaymentStatus[]>> = {
  CREATED: ['CAPTURED', 'FAILED'],
  // A declined attempt on an order can still be followed by a successful one.
  FAILED: ['CAPTURED'],
  CAPTURED: ['REFUND_PENDING'],
  REFUND_PENDING: ['REFUNDED'],
  REFUNDED: [],
};

/**
 * Seat inventory transitions. HELD -> HELD is a takeover of a hold whose expiry has passed.
 * The database CHECK constraint guards the field-level invariants; this guards the lifecycle.
 */
export const SEAT_TRANSITIONS: Readonly<Record<ShowSeatStatus, readonly ShowSeatStatus[]>> = {
  AVAILABLE: ['HELD', 'BOOKED'],
  HELD: ['BOOKED', 'AVAILABLE', 'HELD'],
  BOOKED: ['AVAILABLE'],
};

export function canTransition<T extends string>(
  table: Readonly<Record<T, readonly T[]>>,
  from: T,
  to: T,
): boolean {
  return table[from].includes(to);
}

export function assertBookingTransition(from: BookingStatus, to: BookingStatus): void {
  if (!canTransition(BOOKING_TRANSITIONS, from, to)) {
    throw Errors.invalidTransition('Booking', from, to);
  }
}

export function assertPaymentTransition(from: PaymentStatus, to: PaymentStatus): void {
  if (!canTransition(PAYMENT_TRANSITIONS, from, to)) {
    throw Errors.invalidTransition('Payment', from, to);
  }
}

/**
 * A seat can be reserved when it is free, or when its previous hold has lapsed.
 * Uses the database clock (passed in) so every instance agrees on what "expired" means.
 */
export function isSeatReservable(
  seat: { status: ShowSeatStatus; heldUntil: Date | null },
  now: Date,
): boolean {
  if (seat.status === 'AVAILABLE') return true;
  if (
    seat.status === 'HELD' &&
    seat.heldUntil !== null &&
    seat.heldUntil.getTime() <= now.getTime()
  ) {
    return true;
  }
  return false;
}
