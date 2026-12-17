import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  type RunningApi,
  api,
  makeShow,
  makeUser,
  prisma,
  resetDatabase,
  startApi,
  stopInstances,
} from '../helpers/harness';
import { capture, paymentStatus, reserveAndCheckout, settle } from '../helpers/flows';

describe('cancellations, refunds and inventory restoration (scenario 11)', () => {
  let instance: RunningApi;

  beforeAll(async () => {
    instance = await startApi();
  });

  afterAll(async () => {
    await stopInstances([instance]);
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  it('cancelling a confirmed booking frees its seats, refunds the payment and lets others book them', async () => {
    const booking = await reserveAndCheckout(instance, ['D1', 'D2']);
    expect(await capture(instance, booking)).toBe('confirmed');

    const cancelled = await api(instance.url, 'POST', `/bookings/${booking.bookingId}/cancel`, {
      token: booking.user.token,
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('CANCELLED');
    expect(cancelled.body.cancelledAt).toBeTruthy();

    // Refund is asynchronous: payment waits in REFUND_PENDING until the outbox is drained.
    expect((await paymentStatus(booking.bookingId))?.status).toBe('REFUND_PENDING');
    await settle(instance);
    const payment = await paymentStatus(booking.bookingId);
    expect(payment?.status).toBe('REFUNDED');
    expect(payment?.refundedAt).not.toBeNull();

    const rival = await makeUser();
    const rebook = await api(instance.url, 'POST', `/shows/${booking.show.showId}/holds`, {
      token: rival.token,
      key: 'rebook-after-cancel',
      body: { seatIds: ['D1', 'D2'].map((l) => booking.show.seatByLabel.get(l)!) },
    });
    expect(rebook.status).toBe(201);
  });

  it('refuses to cancel inside the cutoff window', async () => {
    const booking = await reserveAndCheckout(instance, ['D3'], { startsInMinutes: 60 });
    await capture(instance, booking);
    const res = await api(instance.url, 'POST', `/bookings/${booking.bookingId}/cancel`, {
      token: booking.user.token,
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CANCELLATION_WINDOW_CLOSED');
    expect(
      (await prisma.booking.findUniqueOrThrow({ where: { id: booking.bookingId } })).status,
    ).toBe('CONFIRMED');
  });

  it('hides other customers bookings (404, not 403) but lets a super admin cancel', async () => {
    const booking = await reserveAndCheckout(instance, ['D4']);
    await capture(instance, booking);

    const stranger = await makeUser();
    const attempt = await api(instance.url, 'POST', `/bookings/${booking.bookingId}/cancel`, {
      token: stranger.token,
    });
    expect(attempt.status).toBe(404);

    const admin = await makeUser('SUPER_ADMIN', 'admin');
    const byAdmin = await api(instance.url, 'POST', `/bookings/${booking.bookingId}/cancel`, {
      token: admin.token,
    });
    expect(byAdmin.status).toBe(200);
  });

  it('cancelling twice is a no-op: one refund, one cancellation event', async () => {
    const booking = await reserveAndCheckout(instance, ['D5']);
    await capture(instance, booking);
    await api(instance.url, 'POST', `/bookings/${booking.bookingId}/cancel`, {
      token: booking.user.token,
    });
    const again = await api(instance.url, 'POST', `/bookings/${booking.bookingId}/cancel`, {
      token: booking.user.token,
    });
    expect(again.status).toBe(200);
    expect(again.body.status).toBe('CANCELLED');

    await settle(instance);
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: booking.bookingId, type: 'payment.refund_requested' },
      }),
    ).toBe(1);
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: booking.bookingId, type: 'booking.cancelled' },
      }),
    ).toBe(1);
  });

  it('cancelling an unpaid reservation releases the seats without any refund', async () => {
    const show = await makeShow();
    const user = await makeUser();
    const held = await api(instance.url, 'POST', `/shows/${show.showId}/holds`, {
      token: user.token,
      key: 'release-unpaid-01',
      body: { seatIds: [show.seatByLabel.get('D6')!] },
    });
    const res = await api(instance.url, 'POST', `/bookings/${held.body.id}/cancel`, {
      token: user.token,
    });
    expect(res.body.status).toBe('CANCELLED');
    const released = await prisma.showSeat.findUniqueOrThrow({
      where: { showId_seatId: { showId: show.showId, seatId: show.seatByLabel.get('D6')! } },
    });
    expect(released.status).toBe('AVAILABLE');
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: held.body.id, type: 'payment.refund_requested' },
      }),
    ).toBe(0);
  });
});
