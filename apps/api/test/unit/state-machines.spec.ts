import { describe, expect, it } from 'vitest';

import {
  BOOKING_TRANSITIONS,
  PAYMENT_TRANSITIONS,
  assertBookingTransition,
  assertPaymentTransition,
  isSeatReservable,
} from '../../src/booking/state-machines';

describe('booking state machine', () => {
  it('allows confirming a live reservation and late-rescuing an expired one', () => {
    expect(() => {
      assertBookingTransition('RESERVED', 'CONFIRMED');
    }).not.toThrow();
    expect(() => {
      assertBookingTransition('EXPIRED', 'CONFIRMED');
    }).not.toThrow();
  });

  it('never lets a cancelled or failed booking come back to life', () => {
    expect(BOOKING_TRANSITIONS.CANCELLED).toEqual([]);
    expect(BOOKING_TRANSITIONS.FAILED).toEqual([]);
    expect(() => {
      assertBookingTransition('CANCELLED', 'CONFIRMED');
    }).toThrow(/cannot move from CANCELLED/);
    expect(() => {
      assertBookingTransition('FAILED', 'CONFIRMED');
    }).toThrow();
  });

  it('only cancels confirmed bookings, never expires them', () => {
    expect(() => {
      assertBookingTransition('CONFIRMED', 'CANCELLED');
    }).not.toThrow();
    expect(() => {
      assertBookingTransition('CONFIRMED', 'EXPIRED');
    }).toThrow();
  });
});

describe('payment state machine', () => {
  it('requires capture before a refund can be requested', () => {
    expect(() => {
      assertPaymentTransition('CREATED', 'REFUND_PENDING');
    }).toThrow();
    expect(() => {
      assertPaymentTransition('CAPTURED', 'REFUND_PENDING');
    }).not.toThrow();
  });

  it('allows a declined attempt to be followed by a successful capture', () => {
    expect(() => {
      assertPaymentTransition('FAILED', 'CAPTURED');
    }).not.toThrow();
    expect(PAYMENT_TRANSITIONS.REFUNDED).toEqual([]);
  });
});

describe('isSeatReservable', () => {
  const now = new Date('2030-01-01T10:00:00Z');
  const future = new Date('2030-01-01T10:05:00Z');
  const past = new Date('2030-01-01T09:55:00Z');

  it('treats free seats as reservable', () => {
    expect(isSeatReservable({ status: 'AVAILABLE', heldUntil: null }, now)).toBe(true);
  });

  it('treats a live hold as unavailable', () => {
    expect(isSeatReservable({ status: 'HELD', heldUntil: future }, now)).toBe(false);
  });

  it('treats a lapsed hold as reservable even before the sweeper has run', () => {
    expect(isSeatReservable({ status: 'HELD', heldUntil: past }, now)).toBe(true);
  });

  it('never treats a booked seat as reservable', () => {
    expect(isSeatReservable({ status: 'BOOKED', heldUntil: null }, now)).toBe(false);
  });
});
