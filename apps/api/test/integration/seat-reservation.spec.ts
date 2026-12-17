import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { OutboxService } from '../../src/outbox/outbox.service';
import {
  type RunningApi,
  type TestUser,
  api,
  makeShow,
  makeUser,
  prisma,
  resetDatabase,
  startInstances,
  stopInstances,
  type TestShow,
} from '../helpers/harness';

/** Deterministic PRNG so a failing run can be reproduced exactly. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('seat reservation under concurrency', () => {
  let instances: RunningApi[];

  beforeAll(async () => {
    instances = await startInstances(2);
  });

  afterAll(async () => {
    await stopInstances(instances);
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  it('scenario 1: exactly one of 300 simultaneous customers gets a contested seat', async () => {
    const show: TestShow = await makeShow();
    const seatId = show.seatByLabel.get('F5')!;
    const users: TestUser[] = [];
    for (let i = 0; i < 300; i += 1) users.push(await makeUser('CUSTOMER', `race${i}`));

    // Alternate between the two backend instances so they contend on the same rows.
    const responses = await Promise.all(
      users.map((user, i) =>
        api(instances[i % instances.length]!.url, 'POST', `/shows/${show.showId}/holds`, {
          token: user.token,
          key: `race-key-${i.toString().padStart(4, '0')}`,
          body: { seatIds: [seatId] },
        }),
      ),
    );

    const statuses = responses.map((r) => r.status);
    const winners = statuses.filter((s) => s === 201).length;
    const rejected = statuses.filter((s) => s === 409).length;
    const busy = statuses.filter((s) => s === 503).length;
    const unexpected = statuses.filter((s) => ![201, 409, 503].includes(s));

    expect(unexpected).toEqual([]);
    expect(winners).toBe(1);
    expect(rejected + busy).toBe(299);

    const seat = await prisma.showSeat.findUniqueOrThrow({
      where: { showId_seatId: { showId: show.showId, seatId } },
    });
    const winningBooking = responses.find((r) => r.status === 201)?.body as { id: string };
    expect(seat.status).toBe('HELD');
    expect(seat.bookingId).toBe(winningBooking.id);

    const bookingsForSeat = await prisma.bookingSeat.count({
      where: { seatId, showId: show.showId },
    });
    expect(bookingsForSeat).toBe(1);

    console.info(
      `[scenario 1] 300 racers -> winners=${winners} rejected(409)=${rejected} busy(503)=${busy}`,
    );
  });

  it('scenario 3: overlapping multi-seat requests are all-or-nothing and never double-book', async () => {
    const show = await makeShow();
    const pool = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'G1', 'G2'];
    const random = mulberry32(20260101);
    const requests: { user: TestUser; labels: string[] }[] = [];
    for (let i = 0; i < 150; i += 1) {
      const size = 2 + Math.floor(random() * 3);
      const shuffled = [...pool].sort(() => random() - 0.5);
      requests.push({
        user: await makeUser('CUSTOMER', `multi${i}`),
        labels: shuffled.slice(0, size),
      });
    }

    const responses = await Promise.all(
      requests.map((request, i) =>
        api(instances[i % instances.length]!.url, 'POST', `/shows/${show.showId}/holds`, {
          token: request.user.token,
          key: `multi-key-${i.toString().padStart(4, '0')}`,
          body: { seatIds: request.labels.map((label) => show.seatByLabel.get(label)) },
        }),
      ),
    );

    // No 500s: the lock order must rule out deadlocks, and every failure must be a clean rejection.
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => ![201, 409, 503].includes(s))).toEqual([]);

    const successes = responses
      .map((r, i) => ({
        status: r.status,
        labels: requests[i]!.labels,
        booking: r.body as { id?: string },
      }))
      .filter((r) => r.status === 201);
    expect(successes.length).toBeGreaterThan(0);

    // Each successful booking owns exactly the seats it asked for, and no seat is owned twice.
    const owners = new Map<string, string>();
    for (const success of successes) {
      for (const label of success.labels) {
        expect(owners.has(label), `${label} granted to two bookings`).toBe(false);
        owners.set(label, success.booking.id!);
      }
    }

    // Database agrees with the responses, seat by seat.
    for (const label of pool) {
      const seatId = show.seatByLabel.get(label)!;
      const row = await prisma.showSeat.findUniqueOrThrow({
        where: { showId_seatId: { showId: show.showId, seatId } },
      });
      if (owners.has(label)) {
        expect(row.status).toBe('HELD');
        expect(row.bookingId).toBe(owners.get(label));
      } else {
        expect(row.status).toBe('AVAILABLE');
        expect(row.bookingId).toBeNull();
      }
    }

    // A rejected request must leave no trace: exactly one booking row per successful response.
    const bookingCount = await prisma.booking.count({ where: { showId: show.showId } });
    expect(bookingCount).toBe(successes.length);

    console.info(
      `[scenario 3] 150 overlapping requests -> granted=${successes.length} seats-claimed=${owners.size}/${pool.length}`,
    );
  });

  it('never deadlocks when requests lock the same seats in opposite orders', async () => {
    const show = await makeShow();
    const f1 = show.seatByLabel.get('F1')!;
    const f2 = show.seatByLabel.get('F2')!;
    const requests = [];
    for (let i = 0; i < 100; i += 1) {
      const user = await makeUser('CUSTOMER', `order${i}`);
      const seatIds = i % 2 === 0 ? [f1, f2] : [f2, f1];
      requests.push(
        api(instances[i % 2]!.url, 'POST', `/shows/${show.showId}/holds`, {
          token: user.token,
          key: `order-key-${i.toString().padStart(4, '0')}`,
          body: { seatIds },
        }),
      );
    }
    const responses = await Promise.all(requests);
    const statuses = responses.map((r) => r.status);
    expect(statuses).not.toContain(500);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
  });

  it('shares one database across instances: a hold on instance A is visible to instance B at once', async () => {
    const show = await makeShow();
    const seatId = show.seatByLabel.get('C3')!;
    const alice = await makeUser('CUSTOMER', 'alice');
    const bob = await makeUser('CUSTOMER', 'bob');

    const first = await api(instances[0]!.url, 'POST', `/shows/${show.showId}/holds`, {
      token: alice.token,
      key: 'cross-instance-1',
      body: { seatIds: [seatId] },
    });
    expect(first.status).toBe(201);

    const seatMap = await api<{ seats: { seatId: string; status: string }[] }>(
      instances[1]!.url,
      'GET',
      `/shows/${show.showId}/seat-map`,
    );
    expect(seatMap.body.seats.find((s) => s.seatId === seatId)?.status).toBe('HELD');

    const second = await api(instances[1]!.url, 'POST', `/shows/${show.showId}/holds`, {
      token: bob.token,
      key: 'cross-instance-2',
      body: { seatIds: [seatId] },
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('SEATS_UNAVAILABLE');
  });

  it('rolls back the whole reservation when the database fails mid-transaction', async () => {
    const show = await makeShow();
    const seatIds = ['D1', 'D2', 'D3'].map((label) => show.seatByLabel.get(label)!);
    const user = await makeUser('CUSTOMER', 'rollback');
    const outbox = instances[0]!.app.get(OutboxService);

    // Fail after the seat rows and booking row have been written but before the transaction commits.
    const spy = vi
      .spyOn(outbox, 'enqueue')
      .mockRejectedValueOnce(new Error('simulated database failure during commit'));
    try {
      const failed = await api(instances[0]!.url, 'POST', `/shows/${show.showId}/holds`, {
        token: user.token,
        key: 'rollback-key-0001',
        body: { seatIds },
      });
      expect(failed.status).toBe(500);
      expect(failed.body.error.code).toBe('INTERNAL');
    } finally {
      spy.mockRestore();
    }

    const held = await prisma.showSeat.count({
      where: { showId: show.showId, status: { not: 'AVAILABLE' } },
    });
    const bookings = await prisma.booking.count({ where: { showId: show.showId } });
    const keys = await prisma.idempotencyKey.count({ where: { key: 'rollback-key-0001' } });
    expect(held).toBe(0);
    expect(bookings).toBe(0);
    expect(keys).toBe(0);

    // The same key is free to be used again, because nothing was recorded for the failed attempt.
    const retry = await api(instances[0]!.url, 'POST', `/shows/${show.showId}/holds`, {
      token: user.token,
      key: 'rollback-key-0001',
      body: { seatIds },
    });
    expect(retry.status).toBe(201);
  });
});
