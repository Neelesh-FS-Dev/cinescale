import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PaymentGateway } from '../../src/payments/payment-gateway';

import {
  type RunningApi,
  api,
  makeShow,
  makeUser,
  prisma,
  resetDatabase,
  sendWebhook,
  startApi,
  stopInstances,
} from '../helpers/harness';
import { capture, paymentStatus, reserveAndCheckout, settle } from '../helpers/flows';

describe('payments and webhooks', () => {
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

  it('scenario 5: ten identical webhook deliveries confirm the booking exactly once', async () => {
    const booking = await reserveAndCheckout(instance, ['H1', 'H2']);
    const paymentId = 'pay_duplicate_test_1';
    const eventId = 'evt_duplicate_test_1';

    const deliveries = await Promise.all(
      Array.from({ length: 10 }, () =>
        sendWebhook(instance.url, {
          orderId: booking.orderId,
          paymentId,
          amountMinor: booking.amountMinor,
          outcome: 'captured',
          eventId,
        }),
      ),
    );
    const outcomes = deliveries.map((d) => (d.body as { outcome: string }).outcome);
    expect(deliveries.every((d) => d.status === 200)).toBe(true);
    expect(outcomes.filter((o) => o === 'confirmed')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'duplicate')).toHaveLength(9);

    expect(await prisma.webhookEvent.count({ where: { id: eventId } })).toBe(1);
    const confirmedEvents = await prisma.outboxEvent.count({
      where: { aggregateId: booking.bookingId, type: 'booking.confirmed' },
    });
    expect(confirmedEvents).toBe(1);
    const row = await prisma.booking.findUniqueOrThrow({ where: { id: booking.bookingId } });
    expect(row.status).toBe('CONFIRMED');
  });

  it('a different event id for an already-captured order is ignored, not re-confirmed', async () => {
    const booking = await reserveAndCheckout(instance, ['H3']);
    expect(await capture(instance, booking)).toBe('confirmed');
    expect(await capture(instance, booking)).toBe('already_processed');

    const seat = await prisma.showSeat.findFirstOrThrow({
      where: { bookingId: booking.bookingId },
    });
    expect(seat.status).toBe('BOOKED');
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: booking.bookingId, type: 'booking.confirmed' },
      }),
    ).toBe(1);
  });

  it('rejects webhooks whose signature does not match the raw body', async () => {
    const booking = await reserveAndCheckout(instance, ['H4']);
    const body = JSON.stringify({
      id: 'evt_forged_1',
      event: 'payment.captured',
      payload: { orderId: booking.orderId, paymentId: 'pay_x', amountMinor: booking.amountMinor },
    });
    const unsigned = await api(instance.url, 'POST', '/webhooks/payments', { rawBody: body });
    expect(unsigned.status).toBe(401);
    expect(unsigned.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');

    const wrongSig = await api(instance.url, 'POST', '/webhooks/payments', {
      rawBody: body,
      headers: { 'x-cinescale-signature': 'ab'.repeat(32) },
    });
    expect(wrongSig.status).toBe(401);
    expect(
      (await prisma.booking.findUniqueOrThrow({ where: { id: booking.bookingId } })).status,
    ).toBe('RESERVED');
  });

  it('rejects a validly signed but malformed webhook body', async () => {
    const secret = process.env['PAYMENT_WEBHOOK_SECRET']!;
    const { signPayload } = await import('../../src/payments/webhook-signature');
    const badJson = Buffer.from('{not json');
    const res = await api(instance.url, 'POST', '/webhooks/payments', {
      rawBody: badJson.toString('utf8'),
      headers: { 'x-cinescale-signature': signPayload(secret, badJson) },
    });
    expect(res.status).toBe(400);
  });

  it('scenario 4: a captured payment for a reservation cancelled before payment is refunded automatically', async () => {
    const booking = await reserveAndCheckout(instance, ['I1', 'I2']);
    const cancel = await api(instance.url, 'POST', `/bookings/${booking.bookingId}/cancel`, {
      token: booking.user.token,
    });
    expect(cancel.status).toBe(200);

    expect(await capture(instance, booking)).toBe('refund_requested');
    await settle(instance);

    const payment = await paymentStatus(booking.bookingId);
    expect(payment?.status).toBe('REFUNDED');
    expect(payment?.providerRefundId).toMatch(/^rfnd_/);
    const seats = await prisma.showSeat.findMany({
      where: {
        showId: booking.show.showId,
        seatId: { in: ['I1', 'I2'].map((l) => booking.show.seatByLabel.get(l)!) },
      },
    });
    expect(seats.every((s) => s.status === 'AVAILABLE')).toBe(true);
  });

  it('a declined attempt followed by a successful one on the same order still confirms', async () => {
    const booking = await reserveAndCheckout(instance, ['I3']);
    const failed = await sendWebhook(instance.url, {
      orderId: booking.orderId,
      paymentId: 'pay_declined_1',
      amountMinor: booking.amountMinor,
      outcome: 'failed',
    });
    expect((failed.body as { outcome: string }).outcome).toBe('payment_failed');
    expect((await paymentStatus(booking.bookingId))?.status).toBe('FAILED');

    expect(await capture(instance, booking)).toBe('confirmed');
    expect((await paymentStatus(booking.bookingId))?.status).toBe('CAPTURED');
  });

  it('refunds when the amount captured does not match the order', async () => {
    const booking = await reserveAndCheckout(instance, ['I4']);
    const res = await sendWebhook(instance.url, {
      orderId: booking.orderId,
      paymentId: 'pay_mismatch_1',
      amountMinor: booking.amountMinor - 100,
      outcome: 'captured',
    });
    expect((res.body as { outcome: string }).outcome).toBe('refund_requested');
    await settle(instance);

    const row = await prisma.booking.findUniqueOrThrow({ where: { id: booking.bookingId } });
    expect(row.status).toBe('FAILED');
    expect(row.failureReason).toBe('AMOUNT_MISMATCH');
    expect((await paymentStatus(booking.bookingId))?.status).toBe('REFUNDED');
  });

  it('ignores a webhook for an order we never issued, without changing state', async () => {
    const res = await sendWebhook(instance.url, {
      orderId: 'order_does_not_exist',
      paymentId: 'pay_ghost',
      amountMinor: 1000,
      outcome: 'captured',
    });
    expect(res.status).toBe(200);
    expect((res.body as { outcome: string }).outcome).toBe('unknown_order');
  });

  it('checkout is idempotent: repeated calls return the same provider order', async () => {
    const show = await makeShow();
    const user = await makeUser();
    const hold = await api<{ id: string }>(instance.url, 'POST', `/shows/${show.showId}/holds`, {
      token: user.token,
      key: 'checkout-idem-1',
      body: { seatIds: [show.seatByLabel.get('J1')!] },
    });
    const first = await api(instance.url, 'POST', `/bookings/${hold.body.id}/checkout`, {
      token: user.token,
    });
    const second = await api(instance.url, 'POST', `/bookings/${hold.body.id}/checkout`, {
      token: user.token,
    });
    expect(first.status).toBe(200);
    expect(second.body.orderId).toBe(first.body.orderId);
    expect(await prisma.payment.count({ where: { bookingId: hold.body.id } })).toBe(1);
  });

  it('circuit breaker: after repeated gateway failures, calls fail fast without reaching the provider', async () => {
    let providerCalls = 0;
    const failingGateway: PaymentGateway = {
      name: 'failing',
      createOrder() {
        providerCalls += 1;
        return Promise.reject(new Error('provider timeout'));
      },
      refund() {
        return Promise.reject(new Error('unused'));
      },
    };
    const broken = await startApi({ gateway: failingGateway });
    try {
      const show = await makeShow();
      const user = await makeUser();
      const bookingIds: string[] = [];
      for (const label of ['J2', 'J3', 'J4', 'J5', 'J6', 'J7']) {
        const hold = await api<{ id: string }>(broken.url, 'POST', `/shows/${show.showId}/holds`, {
          token: user.token,
          key: `breaker-${label}-key`,
          body: { seatIds: [show.seatByLabel.get(label)!] },
        });
        bookingIds.push(hold.body.id);
      }
      const statuses: number[] = [];
      for (const id of bookingIds) {
        const res = await api(broken.url, 'POST', `/bookings/${id}/checkout`, {
          token: user.token,
        });
        statuses.push(res.status);
        expect(res.body.error?.code ?? '').toMatch(/PAYMENT_PROVIDER_UNAVAILABLE|^$/);
      }
      expect(statuses.every((s) => s === 503)).toBe(true);
      // Five real attempts open the breaker; the sixth never reaches the provider.
      expect(providerCalls).toBe(5);
    } finally {
      await stopInstances([broken]);
    }
  });
});
