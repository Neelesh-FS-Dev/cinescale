import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  type RunningApi,
  api,
  makeShow,
  makeUser,
  prisma,
  resetDatabase,
  sleep,
  startApi,
  stopInstances,
  sweepHolds,
  withEnv,
} from '../helpers/harness';
import { capture, paymentStatus, reserveAndCheckout, settle } from '../helpers/flows';

const HOLD_TTL_SECONDS = '2';

describe('temporary reservations and late payments (scenarios 2 and 14)', () => {
  let instance: RunningApi;

  beforeAll(async () => {
    instance = await withEnv({ HOLD_TTL_SECONDS }, () => startApi());
  });

  afterAll(async () => {
    await stopInstances([instance]);
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  it('a lapsed hold is shown as available and can be taken before the sweeper has run', async () => {
    const show = await makeShow();
    const alice = await makeUser();
    const bob = await makeUser();
    const seatId = show.seatByLabel.get('F9')!;

    const held = await api(instance.url, 'POST', `/shows/${show.showId}/holds`, {
      token: alice.token,
      key: 'lapse-alice-0001',
      body: { seatIds: [seatId] },
    });
    expect(held.status).toBe(201);

    await sleep(2_300);

    const map = await api<{ seats: { seatId: string; status: string }[] }>(
      instance.url,
      'GET',
      `/shows/${show.showId}/seat-map`,
    );
    expect(map.body.seats.find((s) => s.seatId === seatId)?.status).toBe('AVAILABLE');

    const takeover = await api(instance.url, 'POST', `/shows/${show.showId}/holds`, {
      token: bob.token,
      key: 'lapse-bob-0001',
      body: { seatIds: [seatId] },
    });
    expect(takeover.status).toBe(201);
    expect(
      (
        await prisma.showSeat.findUniqueOrThrow({
          where: { showId_seatId: { showId: show.showId, seatId } },
        })
      ).bookingId,
    ).toBe(takeover.body.id);
  });

  it('the sweeper expires lapsed reservations, releases their seats and records an outbox event', async () => {
    const show = await makeShow();
    const user = await makeUser();
    const seatId = show.seatByLabel.get('F10')!;
    const held = await api(instance.url, 'POST', `/shows/${show.showId}/holds`, {
      token: user.token,
      key: 'sweep-key-000001',
      body: { seatIds: [seatId] },
    });
    await sleep(2_300);

    // Two sweeps running at once must not expire anything twice (SKIP LOCKED).
    const [a, b] = await Promise.all([sweepHolds(instance.app), sweepHolds(instance.app)]);
    expect(a + b).toBe(1);

    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: held.body.id } });
    expect(booking.status).toBe('EXPIRED');
    const seat = await prisma.showSeat.findUniqueOrThrow({
      where: { showId_seatId: { showId: show.showId, seatId } },
    });
    expect(seat.status).toBe('AVAILABLE');
    expect(
      await prisma.outboxEvent.count({
        where: { aggregateId: held.body.id, type: 'booking.expired' },
      }),
    ).toBe(1);
  });

  it('an expired reservation cannot be paid for', async () => {
    const show = await makeShow();
    const user = await makeUser();
    const held = await api(instance.url, 'POST', `/shows/${show.showId}/holds`, {
      token: user.token,
      key: 'expired-checkout-01',
      body: { seatIds: [show.seatByLabel.get('G1')!] },
    });
    await sleep(2_300);
    const res = await api(instance.url, 'POST', `/bookings/${held.body.id}/checkout`, {
      token: user.token,
    });
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('HOLD_EXPIRED');
  });

  it('scenario 14a: payment after expiry is honoured when the seats are still free (late rescue)', async () => {
    const booking = await reserveAndCheckout(instance, ['G2', 'G3']);
    await sleep(2_300);
    await sweepHolds(instance.app);

    expect(await capture(instance, booking)).toBe('late_confirmed');
    const row = await prisma.booking.findUniqueOrThrow({ where: { id: booking.bookingId } });
    expect(row.status).toBe('CONFIRMED');
    expect(row.lateConfirmed).toBe(true);
    expect((await paymentStatus(booking.bookingId))?.status).toBe('CAPTURED');
    const seats = await prisma.showSeat.findMany({
      where: { bookingId: booking.bookingId },
    });
    expect(seats.every((s) => s.status === 'BOOKED')).toBe(true);
  });

  it('scenario 14b: payment after expiry is refunded when another customer has taken a seat', async () => {
    const booking = await reserveAndCheckout(instance, ['G4', 'G5']);
    await sleep(2_300);
    await sweepHolds(instance.app);

    const rival = await makeUser();
    const rivalHold = await api(instance.url, 'POST', `/shows/${booking.show.showId}/holds`, {
      token: rival.token,
      key: 'rival-after-expiry-1',
      body: { seatIds: [booking.show.seatByLabel.get('G4')!] },
    });
    expect(rivalHold.status).toBe(201);

    expect(await capture(instance, booking)).toBe('refund_requested');
    await settle(instance);

    const row = await prisma.booking.findUniqueOrThrow({ where: { id: booking.bookingId } });
    expect(row.status).toBe('FAILED');
    expect(row.failureReason).toBe('SEATS_NO_LONGER_AVAILABLE');
    expect((await paymentStatus(booking.bookingId))?.status).toBe('REFUNDED');

    // The rival's booking is untouched: no double-booking and no collateral damage.
    const rivalSeat = await prisma.showSeat.findUniqueOrThrow({
      where: {
        showId_seatId: { showId: booking.show.showId, seatId: booking.show.seatByLabel.get('G4')! },
      },
    });
    expect(rivalSeat.bookingId).toBe(rivalHold.body.id);
    expect(rivalSeat.status).toBe('HELD');
  });

  it('a payment that lands before the sweeper runs, on a seat still ours, is confirmed as a normal late-but-fair payment', async () => {
    const booking = await reserveAndCheckout(instance, ['G6']);
    await sleep(2_300);
    // No sweep: the booking is still RESERVED in the database but its hold has lapsed.
    expect(await capture(instance, booking)).toBe('late_confirmed');
    expect(
      (await prisma.booking.findUniqueOrThrow({ where: { id: booking.bookingId } })).status,
    ).toBe('CONFIRMED');
  });
});
