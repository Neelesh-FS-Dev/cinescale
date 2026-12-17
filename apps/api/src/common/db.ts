import type { Prisma } from '@prisma/client';

export type Tx = Prisma.TransactionClient;

/** Options for every interactive transaction: bounded wait for a connection and total runtime. */
export const TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;

/**
 * Reads the database clock. All expiry decisions use this instead of the application clock,
 * so multiple backend instances with skewed clocks still agree on when a hold has lapsed.
 */
export async function dbNow(tx: Tx): Promise<Date> {
  // Epoch seconds avoid depending on how the driver parses timestamptz text.
  const rows = await tx.$queryRaw<{ epoch: number }[]>`
    SELECT extract(epoch FROM now())::float8 AS epoch`;
  const first = rows[0];
  if (!first) throw new Error('database returned no clock value');
  return new Date(first.epoch * 1000);
}

export interface LockedShowSeat {
  showSeatId: string;
  seatId: string;
  showId: string;
  status: 'AVAILABLE' | 'HELD' | 'BOOKED';
  heldUntil: Date | null;
  bookingId: string | null;
  row: string;
  number: number;
  category: 'STANDARD' | 'PREMIUM' | 'RECLINER';
}

/**
 * Locks the inventory rows for a set of seats of one show, in a deterministic order
 * (ascending seat id). Two transactions that need overlapping seats therefore always acquire
 * their locks in the same order, which rules out the deadlock that unordered locking allows.
 *
 * The lock is held until the surrounding transaction commits or rolls back.
 */
export async function lockShowSeats(
  tx: Tx,
  showId: string,
  seatIds: readonly string[],
): Promise<LockedShowSeat[]> {
  return tx.$queryRaw<LockedShowSeat[]>`
    SELECT ss.id AS "showSeatId", ss."seatId", ss."showId", ss.status::text AS status,
           ss."heldUntil", ss."bookingId", s.row, s.number, s.category::text AS category
    FROM "ShowSeat" ss
    JOIN "Seat" s ON s.id = ss."seatId"
    WHERE ss."showId" = ${showId}::uuid AND ss."seatId" = ANY(${[...seatIds]}::uuid[])
    ORDER BY ss."seatId"
    FOR UPDATE OF ss`;
}

/** Locks every inventory row that belongs to the given bookings, in the same global order. */
export async function lockSeatsOfBookings(tx: Tx, bookingIds: readonly string[]): Promise<void> {
  await tx.$queryRaw`
    SELECT ss.id
    FROM "ShowSeat" ss
    WHERE ss."bookingId" = ANY(${[...bookingIds]}::uuid[])
    ORDER BY ss."seatId"
    FOR UPDATE OF ss`;
}

export interface LockedPayment {
  id: string;
  bookingId: string;
  status: 'CREATED' | 'CAPTURED' | 'REFUND_PENDING' | 'REFUNDED' | 'FAILED';
  amountMinor: number;
  providerOrderId: string;
}

export interface LockedBooking {
  id: string;
  userId: string;
  showId: string;
  status: 'RESERVED' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED' | 'FAILED';
  seatCount: number;
  expiresAt: Date | null;
  lateConfirmed: boolean;
}

/**
 * Global lock order for money and seats: payment -> booking -> seat inventory.
 * Every code path that touches more than one of these must acquire them in this order,
 * otherwise two transactions can deadlock on each other.
 */
export async function lockPaymentByOrderId(tx: Tx, orderId: string): Promise<LockedPayment | null> {
  const rows = await tx.$queryRaw<LockedPayment[]>`
    SELECT id, "bookingId", status::text AS status, "amountMinor", "providerOrderId"
    FROM "Payment" WHERE "providerOrderId" = ${orderId} FOR UPDATE`;
  return rows[0] ?? null;
}

export async function lockPaymentByBookingId(
  tx: Tx,
  bookingId: string,
): Promise<LockedPayment | null> {
  const rows = await tx.$queryRaw<LockedPayment[]>`
    SELECT id, "bookingId", status::text AS status, "amountMinor", "providerOrderId"
    FROM "Payment" WHERE "bookingId" = ${bookingId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

export async function lockBooking(tx: Tx, bookingId: string): Promise<LockedBooking | null> {
  const rows = await tx.$queryRaw<LockedBooking[]>`
    SELECT id, "userId", "showId", status::text AS status, "seatCount", "expiresAt", "lateConfirmed"
    FROM "Booking" WHERE id = ${bookingId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}
