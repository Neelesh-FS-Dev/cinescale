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

describe('idempotent booking requests (scenario 5)', () => {
  let api1: RunningApi;

  beforeAll(async () => {
    api1 = await startApi();
  });

  afterAll(async () => {
    await stopInstances([api1]);
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  it('20 identical retries that arrive together produce exactly one booking', async () => {
    const show = await makeShow();
    const user = await makeUser();
    const seatIds = [show.seatByLabel.get('E4')!];

    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        api(api1.url, 'POST', `/shows/${show.showId}/holds`, {
          token: user.token,
          key: 'retry-storm-key-01',
          body: { seatIds },
        }),
      ),
    );

    expect(responses.every((r) => r.status === 201)).toBe(true);
    const ids = new Set(responses.map((r) => (r.body as { id: string }).id));
    expect(ids.size).toBe(1);
    expect(responses.filter((r) => r.headers.get('idempotent-replayed') === 'true')).toHaveLength(
      19,
    );
    expect(await prisma.booking.count({ where: { userId: user.id } })).toBe(1);
  });

  it('rejects a reused key carrying a different body with 422 instead of silently doing something else', async () => {
    const show = await makeShow();
    const user = await makeUser();
    const first = await api(api1.url, 'POST', `/shows/${show.showId}/holds`, {
      token: user.token,
      key: 'reuse-key-000001',
      body: { seatIds: [show.seatByLabel.get('A1')!] },
    });
    expect(first.status).toBe(201);

    const second = await api(api1.url, 'POST', `/shows/${show.showId}/holds`, {
      token: user.token,
      key: 'reuse-key-000001',
      body: { seatIds: [show.seatByLabel.get('A2')!] },
    });
    expect(second.status).toBe(422);
    expect(second.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('scopes keys to the user, so two customers can use the same key string', async () => {
    const show = await makeShow();
    const alice = await makeUser();
    const bob = await makeUser();
    const a = await api(api1.url, 'POST', `/shows/${show.showId}/holds`, {
      token: alice.token,
      key: 'shared-key-string',
      body: { seatIds: [show.seatByLabel.get('B1')!] },
    });
    const b = await api(api1.url, 'POST', `/shows/${show.showId}/holds`, {
      token: bob.token,
      key: 'shared-key-string',
      body: { seatIds: [show.seatByLabel.get('B2')!] },
    });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect((a.body as { id: string }).id).not.toBe((b.body as { id: string }).id);
  });

  it('requires an Idempotency-Key on reservations', async () => {
    const show = await makeShow();
    const user = await makeUser();
    const res = await api(api1.url, 'POST', `/shows/${show.showId}/holds`, {
      token: user.token,
      body: { seatIds: [show.seatByLabel.get('B3')!] },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});
