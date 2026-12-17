import { z } from 'zod';

export const seatCategorySchema = z.enum(['STANDARD', 'PREMIUM', 'RECLINER']);
export type SeatCategory = z.infer<typeof seatCategorySchema>;

export const showSeatStatusSchema = z.enum(['AVAILABLE', 'HELD', 'BOOKED']);
export type ShowSeatStatus = z.infer<typeof showSeatStatusSchema>;

export const bookingStatusSchema = z.enum([
  'RESERVED',
  'CONFIRMED',
  'EXPIRED',
  'CANCELLED',
  'FAILED',
]);
export type BookingStatus = z.infer<typeof bookingStatusSchema>;

export const paymentStatusSchema = z.enum([
  'CREATED',
  'CAPTURED',
  'REFUND_PENDING',
  'REFUNDED',
  'FAILED',
]);
export type PaymentStatus = z.infer<typeof paymentStatusSchema>;

/** Maximum seats a single reservation may hold. Enforced in the DB as well. */
export const MAX_SEATS_PER_BOOKING = 10;

export const createHoldRequestSchema = z.object({
  seatIds: z
    .array(z.uuid())
    .min(1)
    .max(MAX_SEATS_PER_BOOKING)
    .refine((ids) => new Set(ids).size === ids.length, {
      error: 'seatIds must be unique',
    }),
});
export type CreateHoldRequest = z.infer<typeof createHoldRequestSchema>;

export const bookingSchema = z.object({
  id: z.uuid(),
  showId: z.uuid(),
  status: bookingStatusSchema,
  seatCount: z.number().int().positive(),
  totalMinor: z.number().int().nonnegative(),
  seats: z.array(z.string()),
  movieTitle: z.string(),
  theatreName: z.string(),
  screenName: z.string(),
  startsAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
  confirmedAt: z.iso.datetime().nullable(),
  cancelledAt: z.iso.datetime().nullable(),
  failureReason: z.string().nullable(),
  lateConfirmed: z.boolean(),
  payment: z
    .object({
      status: paymentStatusSchema,
      providerOrderId: z.string(),
      amountMinor: z.number().int().nonnegative(),
    })
    .nullable(),
  createdAt: z.iso.datetime(),
});
export type Booking = z.infer<typeof bookingSchema>;

export const paymentOrderSchema = z.object({
  bookingId: z.uuid(),
  provider: z.string(),
  orderId: z.string(),
  amountMinor: z.number().int().positive(),
  currency: z.string(),
});
export type PaymentOrder = z.infer<typeof paymentOrderSchema>;
